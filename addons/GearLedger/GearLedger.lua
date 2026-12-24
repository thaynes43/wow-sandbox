-- SPDX-License-Identifier: MIT
-- WoW Forever. Writes down what a character wears in each talent spec and what it owns.
-- It only reads: nothing in this file moves, equips, buys, sells or sends anything.
local VERSION, FORMAT = "1.0.1", 1

-- Seconds.
local SOON = .5 -- One look for a whole burst of events.
local SECOND_LOOK = 1.5 -- "Nothing at all" counts only when seen twice, this far apart.
local SETTLED = 120 -- Gear counts for a spec after this long in it without a change.
local BORROWED = 600 -- The same, for gear that is on record for another spec.
local PATIENCE = 10 -- With an item the client was asked to load.

-- Raised while reading. LOADING: the client does not have it yet. CLOSED: not to be seen now.
local LOADING, CLOSED = {}, {}

local db, me -- The saved table, and this character's part of it.
local stale = {} -- Part -> true, or the set of containers that changed.
local known = {} -- Part -> true while the record is what the game shows.
local problems = {} -- Part -> why it could not be read.
local inWorld, atBank, closing, waiting

---------------------------------------------------------------------------
-- The client's functions. Each is looked up when it is called. One that is
-- missing, or a value the game hides from addons, fails only the part that
-- asked for it.

local function visible(label, ...)
    if issecretvalue then
        for i = 1, select("#", ...) do
            if issecretvalue((select(i, ...))) then error(label .. " is hidden by the game", 0) end
        end
    end
    return ...
end

local function client(name, space)
    local label = space and space .. "." .. name or name
    return function(...)
        local home = _G
        if space then home = _G[space] end
        local call = type(home) == "table" and home[name]
        if type(call) ~= "function" then error(label .. " is missing", 0) end
        return visible(label, call(...))
    end
end

local function field(record, key)
    return (visible(key, record[key]))
end

local function enum(group, name)
    local values = type(Enum) == "table" and Enum[group]
    local value = type(values) == "table" and values[name]
    if not value then error("Enum." .. group .. "." .. name .. " is missing", 0) end
    return value
end

local getTime, getServerTime = client("GetTime"), client("GetServerTime")
local isFighting = client("InCombatLockdown")
local getGUID, getName, getClass = client("UnitGUID"), client("UnitName"), client("UnitClass")
local getRace, getFaction, getLevel = client("UnitRace"), client("UnitFactionGroup"), client("UnitLevel")
local getMoney = client("GetMoney")
local getWornID, getWornLink = client("GetInventoryItemID"), client("GetInventoryItemLink")
local isCached = client("IsItemDataCachedByID", "C_Item")
local requestItem = client("RequestLoadItemDataByID", "C_Item")
local getSlots = client("GetContainerNumSlots", "C_Container")
local getItem = client("GetContainerItemInfo", "C_Container")
local getItemID = client("GetContainerItemID", "C_Container")
local hasItem = client("HasContainerItem", "C_Container")
local getBagSlot = client("ContainerIDToInventoryID", "C_Container")
local canViewBank = client("CanViewBank", "C_Bank")
local getBankLock = client("FetchBankLockedReason", "C_Bank")
local getBankTabs = client("FetchPurchasedBankTabData", "C_Bank")
local getSpecCount = client("GetNumSpecGroups")
local getActiveSpec = client("GetActiveSpecGroup", "C_SpecializationInfo")
local getTalents = client("GetCombatConfigIDForSpecGroup", "C_SpecializationInfo")
local getConfig = client("GetConfigInfo", "C_Traits")
local isEditing = client("ConfigHasStagedChanges", "C_Traits")
local getTrees = client("GetGroupDisplayInfoByTreeID", "C_Traits")
local getPoints = client("GetGroupCurrencyInfo", "C_Traits")
local getSetIDs = client("GetEquipmentSetIDs", "C_EquipmentSet")
local getSet = client("GetEquipmentSetInfo", "C_EquipmentSet")
local getSetItems = client("GetItemIDs", "C_EquipmentSet")
local getSetPlaces = client("GetItemLocations", "C_EquipmentSet")
local getSetIgnored = client("GetIgnoredSlots", "C_EquipmentSet")
local findPlace = client("EquipmentManager_GetLocationData")

---------------------------------------------------------------------------
-- Items

-- The item string inside a link, without color and name.
local function itemString(link)
    if type(link) ~= "string" then return nil end
    return link:match("|H(item:%d[^|]*)|h") or link:match("^item:%d[^|]*$")
end

local held -- Set when a slot has an item the client has not loaded.
local asked, answered = {}, {} -- Item id -> when it was asked for, and whether loading it worked.

-- The item string for an item that is there. Nil while the client is still loading it.
local function itemAt(id, link)
    local item, late = itemString(link), asked[id] and getTime() - asked[id] >= PATIENCE
    if item and (answered[id] ~= nil or late or isCached(id)) then return item end
    -- The client has no more to say about it: it cannot load the item, or its link is another kind.
    if answered[id] == false or type(link) == "string" and link ~= "" and isCached(id) then
        return "item:" .. id
    end
    if answered[id] == nil and (late or not asked[id]) and not isCached(id) then
        asked[id] = getTime()
        requestItem(id)
    end
    held = true
end

-- Nothing at all is also what a client shows that has not loaded yet or is shutting down.
local emptySince = {}
local lookAgain -- Seconds until the second look at something empty.
local function believe(what, empty)
    if not empty then
        emptySince[what] = nil
        return
    end
    emptySince[what] = emptySince[what] or getTime()
    local left = SECOND_LOOK - (getTime() - emptySince[what])
    if closing or left > 0 then
        lookAgain = left
        error(LOADING)
    end
end

---------------------------------------------------------------------------
-- Bags and banks. The numbers are Enum.BagIndex and part of the file format.

local BAGS = { part = "bags", first = 0, numbers = { Keyring = -1, Backpack = 0, Bag_1 = 1, ReagentBag = 5 } }
local BANK = {
    part = "bank", first = 6, last = 14, kind = "Character", bags = "Characterbanktab",
    numbers = { CharacterBankTab_1 = 6, CharacterBankTab_9 = 14 },
}
local ACCOUNT = {
    part = "accountBank", first = 15, last = 23, kind = "Account", bags = "Accountbanktab",
    numbers = { AccountBankTab_1 = 15, AccountBankTab_9 = 23 },
}

local function placeOf(bag)
    if bag >= -1 and bag <= 5 then return BAGS end
    return bag >= ACCOUNT.first and ACCOUNT or BANK
end

local function recordOf(place)
    if place == ACCOUNT then return db.accountBank end
    return me and me[place.part]
end

local function containersIn(place, old)
    if place == BAGS then return { -1, 0, 1, 2, 3, 4, 5 } end
    local kind = enum("BankType", place.kind)
    if not canViewBank(kind) or getBankLock(kind) ~= nil then error(CLOSED) end
    local tabs, list = getBankTabs(kind), {}
    if type(tabs) ~= "table" then error(LOADING) end
    for _, tab in ipairs(tabs) do
        local bag = field(tab, "ID")
        if bag < place.first or bag > place.last then error("unknown bank tab " .. bag, 0) end
        list[#list + 1] = bag
    end
    -- The game gives everyone the first tab of their own bank, and a tab is never lost.
    if not list[1] and (place == BANK or old and next(old.containers)) then error(LOADING) end
    return list
end

-- The bag that gives a container its slots: is there one, and which. The backpack,
-- the keyring and the first tab of a bank are built in.
local function bagItem(place, bag)
    if bag <= place.first then return false end
    if place.bags then
        local info = getItem(enum("BagIndex", place.bags), bag - place.first + 1)
        return info ~= nil, info and itemString(field(info, "hyperlink"))
    end
    local slot = getBagSlot(bag)
    local id = slot and getWornID("player", slot)
    if not id then return false end
    return true, itemAt(id, getWornLink("player", slot))
end

-- Nil for a place without a bag. Sets `held` when something is not loaded.
local function readContainer(place, bag)
    local slots = getSlots(bag) or 0
    local hasBag, link = bagItem(place, bag)
    if slots == 0 then
        if hasBag or bag == place.first then held = true end
        return nil
    end
    local container = { slots = slots, bag = link, items = {} }
    for slot = 1, slots do
        local info = getItem(bag, slot)
        if info then
            local count = field(info, "stackCount") or 1
            local item = itemAt(field(info, "itemID"), field(info, "hyperlink"))
            container.items[slot] = item and {
                link = item,
                count = count > 1 and count or nil,
                bound = field(info, "isBound") and true or nil,
            }
        elseif hasItem(bag, slot) then
            local id = getItemID(bag, slot)
            if id then itemAt(id) end
            held = true
        end
    end
    return container
end

-- All or nothing: an item that moved is then never missing and never in two containers.
local function readPlace(place)
    for name, number in pairs(place.numbers) do
        if enum("BagIndex", name) ~= number then error("the game numbers its bags differently now", 0) end
    end
    local old, changed = recordOf(place), stale[place.part]
    local containers, empty = {}, true
    held = false
    for _, bag in ipairs(containersIn(place, old)) do
        local container
        if old and changed ~= true and not changed[bag] then
            container = old.containers[bag]
        else
            container = readContainer(place, bag)
        end
        containers[bag] = container
        if container and next(container.items) then empty = false end
    end
    if held then error(LOADING) end
    believe(place.part, empty)
    local record = { at = getServerTime(), containers = containers }
    if place == ACCOUNT then db.accountBank = record else me[place.part] = record end
end

---------------------------------------------------------------------------
-- The character

local function readCharacter()
    local id = getGUID("player")
    local name, surname = getName("player")
    local _, class = getClass("player")
    local _, race = getRace("player")
    local faction, level = getFaction("player"), getLevel("player")
    if not (id and name and class and race and faction and level) then error(LOADING) end
    -- The client's own name helpers allow for both names arriving as one.
    local separators = type(Constants) == "table" and Constants.CharacterNameSeparatorConsts
    local separator = separators and separators.CHARACTERNAME_SURNAME_SEPARATOR
    if (not surname or surname == "") and separator and separator ~= "" then
        local from, to = name:find(separator, 2, true)
        if from then name, surname = name:sub(1, from - 1), name:sub(to + 1) end
    end
    if type(db.characters[id]) ~= "table" then db.characters[id] = {} end
    me = db.characters[id]
    me.name, me.surname = name, surname ~= "" and surname or nil
    me.class, me.race, me.faction, me.level = class, race, faction, level
    if type(me.specs) ~= "table" then me.specs = {} end
end

local function readMoney()
    local money = getMoney()
    if type(money) ~= "number" or closing and money == 0 then error(LOADING) end
    me.money = money
end

local function readSpecs()
    local count, active = getSpecCount(), getActiveSpec()
    if not count or not active or count < 1 or active < 1 then error(LOADING) end
    me.specCount, me.activeSpec = count, active
    for spec = 1, math.max(count, active) do me.specs[spec] = me.specs[spec] or {} end
end

-- Points per talent tree, the way the talent window puts them above the trees.
local function treesOf(spec)
    local config = getTalents(spec)
    if not config then return nil end
    if isEditing(config) then error(LOADING) end
    local info = getConfig(config)
    local shown = info and getTrees(field(info, "treeIDs")[1])
    if not shown or not shown[1] then error(LOADING) end
    local groups, spent, trees, total = {}, {}, {}, 0
    for i, tree in ipairs(shown) do groups[i] = field(tree, "groupID") end
    for _, group in ipairs(getPoints(config, groups) or {}) do
        local currency = field(group, "currencyInfos")[1]
        spent[field(group, "traitNodeGroupID")] = currency and field(currency, "spent")
    end
    for i, tree in ipairs(shown) do
        local points = spent[groups[i]] or 0
        trees[i] = { name = field(tree, "displayName"), points = points }
        total = total + points
    end
    believe("talents " .. spec, total == 0)
    return trees
end

local function readTalents()
    local loading
    for spec = 1, me.specCount do
        local ok, trees = pcall(treesOf, spec)
        if ok then me.specs[spec].trees = trees or me.specs[spec].trees
        elseif trees == LOADING then loading = true
        else error(trees, 0) end
    end
    if loading then error(LOADING) end
end

local function readGear()
    local items = {}
    held = false
    for slot = 0, 19 do
        local id = getWornID("player", slot)
        if id then items[slot] = itemAt(id, getWornLink("player", slot)) end
    end
    if held then error(LOADING) end
    believe("gear", not next(items))
    me.equipped = { at = getServerTime(), items = items }
end

---------------------------------------------------------------------------
-- Which gear belongs to which spec. The README has the rule in plain words.

-- Two sets of gear are the same when these agree. A link also holds a number of its
-- own, the wearer's level and their spec, which change while the gear stays the same.
-- Ammo, shirt and tabard say nothing about a spec.
local shapes = setmetatable({}, { __mode = "k" }) -- A table of items never changes once it is read.
local function shapeOf(items)
    if shapes[items] then return shapes[items] end
    local shape = {}
    for slot = 1, 18 do
        if items[slot] and slot ~= 4 then
            local fields, n = {}, 0
            for part in (items[slot] .. ":"):gmatch("([^:]*):") do
                n = n + 1
                if n < 9 or n > 11 then fields[#fields + 1] = part end
            end
            shape[#shape + 1] = slot .. "=" .. table.concat(fields, ":"):gsub(":+$", "")
        end
    end
    shapes[items] = table.concat(shape, " ")
    return shapes[items]
end

local clock = {} -- The gear on now, the spec it is worn in, and since when.
local switched -- No gear has counted for this spec since the switch to it.
local swapped -- The game's equipment set that was put on since.
local countsAt -- When the gear on now will count for the active spec. Nil if it does.

local function judgeGear()
    local spec, items = me.activeSpec, me.equipped.items
    local shape = shapeOf(items)
    countsAt = nil
    if shape == "" then return end
    local arrived = not clock.spec
    if clock.spec ~= spec or clock.shape ~= shape then
        if not arrived and clock.spec ~= spec then switched = true end
        clock = { spec = spec, shape = shape, since = getTime() }
    end
    local mine, borrowed, first = me.specs[spec], false, true
    for other, record in pairs(me.specs) do
        if record.worn then
            first = false
            if other ~= spec and shapeOf(record.worn) == shape then borrowed = true end
        end
    end
    if arrived and borrowed then switched = true end -- The game was closed right after a switch.
    local counts = first or me.specCount == 1 or mine.worn and shapeOf(mine.worn) == shape
    if not counts and switched and swapped and not borrowed then
        local _, _, _, isOn = getSet(swapped)
        counts = isOn
    end
    local due = clock.since + (borrowed and BORROWED or SETTLED)
    if not counts and getTime() < due then
        countsAt = due
        return
    end
    -- A copy: whether the game writes a table that is in the file twice is not documented.
    local worn = {}
    for slot, item in pairs(items) do worn[slot] = item end
    mine.worn, mine.wornAt = worn, getServerTime()
    switched, swapped = nil, nil
end

---------------------------------------------------------------------------
-- The game's own equipment sets

local setsChanged -- The game has said something about its sets since login.

-- A set names its items by id and says where they are. The link comes from the record.
local function linkAt(location, id)
    if type(location) ~= "number" then return nil end
    local spot, item = findPlace(location), nil
    if spot.isBags then
        local record = recordOf(placeOf(spot.bag))
        local container = record and record.containers[spot.bag]
        item = container and container.items[spot.slot]
        item = item and item.link
    elseif spot.isPlayer then
        item = me.equipped and me.equipped.items[spot.slot]
    end
    return item and tonumber(item:match("^item:(%d+)")) == id and item or nil
end

local function readSets()
    local list = {}
    for _, id in ipairs(getSetIDs() or {}) do
        local name = getSet(id)
        local ids, places = getSetItems(id), getSetPlaces(id) or {}
        if not name or not ids then error(LOADING) end
        local set = { id = id, name = name, items = {}, ignored = {} }
        for slot, ignored in pairs(getSetIgnored(id) or {}) do
            if visible("an ignored slot", ignored) then set.ignored[slot] = true end
        end
        for slot, item in pairs(ids) do
            if visible("a set's item", item) > 0 and not set.ignored[slot] then
                set.items[slot] = { id = item, link = linkAt(visible("a set's item", places[slot]), item) }
            end
        end
        list[#list + 1] = set
    end
    -- Having no sets looks the same as sets that have not arrived.
    if not list[1] and not setsChanged then error(CLOSED) end
    believe("sets", not list[1])
    me.sets = { at = getServerTime(), list = list }
end

---------------------------------------------------------------------------
-- Looking

local function say(message)
    print("|cffffd55aGearLedger|r  " .. message)
end

local visit -- The banks recorded since the bank was opened, until that was said.
local function tellVisit()
    if not visit or not next(visit) then return end
    say((visit.bank and visit.accountBank and "Bank and account bank"
        or visit.bank and "Bank" or "Account bank") .. " recorded.")
    visit = nil
end

local function read(part, how, ...)
    local ok, err = pcall(how, ...)
    known[part] = ok or nil
    if ok then
        stale[part], problems[part] = nil, nil
    elseif err == LOADING then
        waiting = true
    elseif err ~= CLOSED then
        stale[part], problems[part] = nil, tostring(err)
    end
    return ok
end

local function outdated(part, bag)
    known[part] = nil
    if not bag then
        stale[part] = true
    elseif stale[part] ~= true then
        stale[part] = stale[part] or {}
        stale[part][bag] = true
    end
end

-- What is known is known to be true at this moment: every change is an event.
local function stamp()
    local ok, now = pcall(getServerTime)
    if not me or not ok then return end
    me.seenAt, db.savedAt = now, now
    if known.bags then me.bags.at = now end
    if known.sets and me.sets then me.sets.at = now end
    if known.gear then
        me.equipped.at = now
        local mine = known.specs and me.specs[me.activeSpec]
        if mine and mine.worn and shapeOf(mine.worn) == shapeOf(me.equipped.items) then mine.wornAt = now end
    end
end

local look, waking
local function wake(seconds)
    local ok, now = pcall(getTime)
    if not ok or waking and waking <= now + seconds then return end
    local due = now + seconds
    waking = due
    C_Timer.After(seconds, function()
        if waking ~= due then return end -- An earlier look took over.
        waking = nil
        look()
    end)
end

local tries = 0
function look()
    if not db or not inWorld then return end
    local ok, fighting = pcall(isFighting)
    if ok and fighting then return end -- The end of combat calls for a look.
    waiting, lookAgain = false, nil
    local moved, left
    if stale.character then read("character", readCharacter) end
    if me then
        if stale.money then read("money", readMoney) end
        read("specs", readSpecs)
        if stale.talents and known.specs then read("talents", readTalents) end
        if stale.gear then moved = read("gear", readGear) end
        if known.gear and known.specs then read("gear by spec", judgeGear) end
        if stale.bags then moved = read("bags", readPlace, BAGS) or moved end
        if atBank then
            local others = waiting
            waiting = false
            for _, place in ipairs({ BANK, ACCOUNT }) do
                if stale[place.part] and read(place.part, readPlace, place) then
                    moved = true
                    if visit then visit[place.part] = true end
                end
            end
            if not waiting then tellVisit() end
            waiting = waiting or others
        end
        if moved then outdated("sets") end
        if stale.sets then read("sets", readSets) end
        stamp()
        left = countsAt and math.max(countsAt - getTime(), 0)
    end
    if waiting then
        tries = tries + 1
        left = math.min(left or 60, 2 ^ tries, math.max(lookAgain or 60, 0))
    else
        tries = 0
    end
    if left then wake(left) end
end

-- The last chance before the game writes the file. What changed is read once more in
-- full, so that a client that has already let go of its data shows as empty.
local function lastLook()
    closing = true
    for part in pairs(stale) do stale[part] = true end
    look()
    closing = false
end

---------------------------------------------------------------------------
-- Events

local function openBank()
    if atBank then return end
    atBank, visit = true, {}
    emptySince.bank, emptySince.accountBank = nil, nil
    outdated("bank")
    outdated("accountBank")
    look()
    wake(1) -- For a bank that could not be seen yet at this very moment.
end

local function closeBank()
    if atBank then tellVisit() end
    atBank, visit = false, nil
    stale.bank, stale.accountBank = nil, nil
end

local function banksChanged()
    if not atBank then return end
    outdated("bank")
    outdated("accountBank")
    wake(SOON)
end

local function isBankWindow(kind)
    local ok, yes = pcall(function()
        local kinds = Enum.PlayerInteractionType
        return kind == kinds.Banker or kind == kinds.CharacterBanker or kind == kinds.AccountBanker
    end)
    return ok and yes
end

local function changed(part)
    return function()
        outdated(part)
        wake(SOON)
    end
end

local on = {
    PLAYER_LOGIN = function()
        if type(GearLedgerDB) ~= "table" or GearLedgerDB.format ~= FORMAT then GearLedgerDB = {} end
        db = GearLedgerDB
        db.format, db.addon = FORMAT, VERSION
        if type(db.characters) ~= "table" then db.characters = {} end
    end,
    PLAYER_ENTERING_WORLD = function()
        inWorld = true
        for _, part in ipairs({ "character", "money", "specs", "talents", "gear", "bags", "sets" }) do
            outdated(part)
        end
        wake(1)
    end,
    PLAYER_LEAVING_WORLD = function()
        lastLook()
        closeBank()
        inWorld = false
    end,
    -- Leaving the world comes first, so by now everything has been read.
    PLAYER_LOGOUT = function()
        if inWorld then lastLook() end
        stamp()
    end,
    PLAYER_REGEN_ENABLED = function() wake(1) end,

    PLAYER_LEVEL_UP = changed("character"),
    PLAYER_MONEY = changed("money"),
    ACTIVE_TALENT_GROUP_CHANGED = function(spec)
        stamp() -- The last moment in the old spec's gear.
        if me and spec ~= me.activeSpec then switched = true end
        swapped = nil
        known.specs = nil
        outdated("talents")
        wake(SOON)
    end,
    PLAYER_TALENT_UPDATE = changed("talents"),
    TRAIT_CONFIG_CREATED = changed("talents"),
    TRAIT_CONFIG_UPDATED = changed("talents"),

    PLAYER_EQUIPMENT_CHANGED = changed("gear"),
    UNIT_INVENTORY_CHANGED = changed("gear"), -- An enchant on something worn.
    EQUIPMENT_SWAP_FINISHED = function(worked, set)
        if worked then swapped = set end
        outdated("gear")
        wake(SOON)
    end,
    EQUIPMENT_SETS_CHANGED = function()
        setsChanged = true
        outdated("sets")
        wake(SOON)
    end,

    BAG_UPDATE = function(bag)
        if bag < -1 then return banksChanged() end -- The bags in a bank's own slots.
        local place = placeOf(bag)
        if place ~= BAGS and not atBank then return end
        outdated(place.part, bag)
        wake(SOON)
    end,
    -- The end of one burst. A bank can close at any moment, so it is not left for later.
    BAG_UPDATE_DELAYED = function()
        if atBank then look() end
    end,
    BAG_CONTAINER_UPDATE = function()
        outdated("bags")
        banksChanged()
        wake(SOON)
    end,
    BANKFRAME_OPENED = openBank,
    BANKFRAME_CLOSED = closeBank,
    PLAYER_INTERACTION_MANAGER_FRAME_SHOW = function(kind)
        if isBankWindow(kind) then openBank() end
    end,
    PLAYER_INTERACTION_MANAGER_FRAME_HIDE = function(kind)
        if isBankWindow(kind) then closeBank() end
    end,
    BANK_TABS_CHANGED = banksChanged,
    PLAYERBANKSLOTS_CHANGED = banksChanged,
    PLAYER_ACCOUNT_BANK_TAB_SLOTS_CHANGED = banksChanged,

    ITEM_DATA_LOAD_RESULT = function(id, worked)
        if not asked[id] then return end
        asked[id] = nil
        answered[id] = worked and true or false
        wake(SOON)
    end,
}

-- These count while the world is loading or unloading. Anything else then is not a change.
local always = { PLAYER_LOGIN = true, PLAYER_ENTERING_WORLD = true, PLAYER_LOGOUT = true }

local frame = CreateFrame("Frame")
frame:SetScript("OnEvent", function(_, event, ...)
    if not inWorld and not always[event] then return end
    local ok, err = pcall(on[event], ...)
    if not ok then problems[event] = tostring(err) end
end)
for event in pairs(on) do
    local ok, registered
    if event == "UNIT_INVENTORY_CHANGED" then
        ok, registered = pcall(frame.RegisterUnitEvent, frame, event, "player")
    else
        ok, registered = pcall(frame.RegisterEvent, frame, event)
    end
    if not ok or registered == false then problems[event] = "the game does not have this event" end
end

---------------------------------------------------------------------------
-- /gearledger

local function ago(at, now)
    local seconds = now - at
    if seconds < 60 then return "just now" end
    if seconds < 3600 then return math.floor(seconds / 60) .. " min ago" end
    if seconds < 172800 then return math.floor(seconds / 3600) .. " h ago" end
    return math.floor(seconds / 86400) .. " days ago"
end

local function count(items)
    local n = 0
    for _ in pairs(items) do n = n + 1 end
    return n == 1 and "1 item" or n .. " items"
end

local function describe(record, now)
    local all = {}
    for bag, container in pairs(record.containers) do
        for slot in pairs(container.items) do all[bag .. ":" .. slot] = true end
    end
    return count(all) .. ", " .. ago(record.at, now)
end

local function report()
    local now = getServerTime()
    if not me then
        say("Nothing recorded yet.")
    else
        for spec, record in ipairs(me.specs) do
            local points = {}
            for i, tree in ipairs(record.trees or {}) do points[i] = tree.points end
            local line = "Spec " .. spec .. (points[1] and " (" .. table.concat(points, "/") .. ")" or "") .. ": "
            line = line .. (record.worn and count(record.worn) .. ", " .. ago(record.wornAt, now) or "no gear recorded yet") .. "."
            if spec == me.activeSpec and countsAt then
                local minutes = math.max(1, math.ceil((countsAt - getTime()) / 60))
                line = line .. " What you wear now counts in " .. minutes .. " min."
            end
            say(line)
        end
        say("Bags: " .. (me.bags and describe(me.bags, now) or "not recorded yet") .. ".")
        say("Bank: " .. (me.bank and describe(me.bank, now) or "never seen. Open your bank once") .. ".")
        say("Account bank: " .. (db.accountBank and describe(db.accountBank, now) or "never seen. Open your bank once") .. ".")
    end
    for part, why in pairs(problems) do
        say("Could not read " .. (part == "accountBank" and "account bank" or part) .. ": " .. why .. ".")
    end
    say("The game saves this to disk when you log out or type /reload.")
end

SLASH_GEARLEDGER1 = "/gearledger"
SlashCmdList.GEARLEDGER = function()
    local ok, err = pcall(report)
    if not ok then say("Could not report: " .. tostring(err)) end
end
