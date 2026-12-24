-- SPDX-License-Identifier: MIT
-- Run from the repository root with Lua 5.1. The game never loads this file.
-- GEARLEDGER_EXAMPLE=<path> also writes an example of the saved file to that path.
-- Every character here is made up. Item numbers are from packages/db/reference.
local ROOT = "addons/GearLedger/"
local function read(path)
    local file = assert(io.open(ROOT .. path, "rb"))
    local contents = file:read("*a")
    file:close()
    return contents
end

local toc = read("GearLedger.toc")
local version = assert(toc:match("## Version:%s*(%S+)"))
assert(toc:match("## Interface:%s*(%d+)") == "16001")
assert(toc:match("## SavedVariables:%s*(%S+)") == "GearLedgerDB")
assert(toc:match("\n([%w_]+%.lua)") == "GearLedger.lua")

---------------------------------------------------------------------------
-- Helpers

local function show(value)
    if type(value) ~= "table" then return tostring(value) end
    local parts = {}
    for k, v in pairs(value) do parts[#parts + 1] = tostring(k) .. "=" .. show(v) end
    table.sort(parts)
    return "{" .. table.concat(parts, " ") .. "}"
end

local function same(got, want, what)
    if show(got) ~= show(want) then
        error((what or "value") .. "\n  got  " .. show(got) .. "\n  want " .. show(want), 2)
    end
end

-- What the game writes to disk: list entries without a key, everything else with one.
local function serialize(value, indent)
    local kind = type(value)
    if kind == "string" then return string.format("%q", value) end
    if kind == "number" or kind == "boolean" then return tostring(value) end
    assert(kind == "table", "the game cannot save a " .. kind)
    local inner, lines, listed = indent .. "\t", {}, #value
    for i = 1, listed do lines[i] = inner .. (value[i] == nil and "nil" or serialize(value[i], inner)) .. ",\n" end
    local keys = {}
    for key in pairs(value) do
        if type(key) ~= "number" or key < 1 or key > listed then keys[#keys + 1] = key end
    end
    table.sort(keys, function(a, b)
        if type(a) == type(b) then return a < b end
        return type(a) == "number"
    end)
    for _, key in ipairs(keys) do
        lines[#lines + 1] = inner .. "[" .. serialize(key, "") .. "] = " .. serialize(value[key], inner) .. ",\n"
    end
    return "{\n" .. table.concat(lines) .. indent .. "}"
end

-- The ids of items by slot, from links or from numbers.
local function ids(items)
    if not items then return nil end
    local out = {}
    for slot, item in pairs(items) do
        out[slot] = type(item) == "number" and item or tonumber(item:match("^item:(%d+)"))
    end
    return out
end

---------------------------------------------------------------------------
-- A made-up world. It keeps what the game keeps while the player is away.

local SECRET = newproxy(true) -- Any use of it is an error, like a value the game hides.
for _, name in ipairs({ "__index", "__eq", "__lt", "__le", "__concat", "__len", "__add", "__tostring", "__call" }) do
    getmetatable(SECRET)[name] = function() error("a secret value was used") end
end

local TANK = { [1] = 12640, [5] = 12422, [6] = 12424, [8] = 12426, [16] = 810 }
local HEAL = { [1] = 7934, [5] = 14154, [6] = 13856, [8] = 19056, [16] = 7960 }
local ENCHANT, SUFFIX = { [12640] = 1503 }, { [7934] = 12690 }

local function newWorld(changes)
    local world = {
        time = 1798147000, clock = 50, first = "Madeup", last = "Example", id = "Player-1-00000001",
        class = "PALADIN", race = "Human", level = 60, money = 1234567,
        spec = 1, specs = 2, trees = { "Holy", "Protection", "Retribution" },
        points = { { 0, 31, 20 }, { 31, 20, 0 } },
        worn = {}, sets = {}, notLoaded = {}, hidden = {}, absent = {},
        boxes = {
            [-1] = { slots = 32, [1] = { 11000, bound = true } },
            [0] = { slots = 16, [1] = { 6948, bound = true }, [3] = { 14047, count = 20 } },
            [1] = { slots = 18, bag = 14156, [2] = { 13446, count = 5 } },
            [5] = { slots = 0 },
            [6] = { slots = 24, [1] = { 12360, count = 7 } },
            [7] = { slots = 16, bag = 10050, [16] = { 2512, count = 200 } },
            [8] = { slots = 0 },
            [15] = { slots = 24, [4] = { 13468, count = 3 } },
        },
        tabs = { Character = { 6, 7, 8 }, Account = { 15 } },
    }
    for slot, id in pairs(TANK) do world.worn[slot] = id end
    for slot, id in pairs(HEAL) do world.boxes[1][slot + 2] = { id, bound = true } end
    world.sets = {
        { id = 0, name = "Tank", items = TANK, ignored = { [4] = true, [19] = true } },
        { id = 3, name = "Heal", items = HEAL, ignored = { [4] = true, [19] = true } },
    }
    for key, value in pairs(changes or {}) do world[key] = value end
    return world
end

---------------------------------------------------------------------------
-- A made-up client: one login. It offers only what the addon may use, so a
-- function that moves, equips or sells something would be an unknown name.

local STANDARD = {}
for name in ("assert error getmetatable ipairs math next pairs pcall rawequal rawget rawset select "
    .. "setmetatable string table tonumber tostring type unpack"):gmatch("%S+") do STANDARD[name] = true end

local function login(world, saved)
    local client = { chat = {}, reads = 0, boxReads = {}, timers = {}, events = {} }
    local env = { GearLedgerDB = saved, SlashCmdList = {} }
    local handler
    world.combat, world.bank, world.gone = world.combat or false, false, false

    local function link(id)
        local bonus = SUFFIX[id] and "1:" .. SUFFIX[id] or ""
        -- The client puts the wearer's level and spec into a link.
        return "|cff1eff00|Hitem:" .. table.concat({ id, ENCHANT[id] or "", "", "", "", "", "", "",
            world.level, 64 + world.spec, "", "", bonus, "", "" }, ":") .. "|h[Item " .. id .. "]|h|r"
    end
    local function noLink(id) return world.notLoaded[id] and world.notLoaded[id] ~= "no answer" end

    -- A closed bank still has its slots, but shows nothing in them. So does a client shutting down.
    local function box(bag)
        client.reads = client.reads + 1
        client.boxReads[bag] = (client.boxReads[bag] or 0) + 1
        local found = world.boxes[bag] or { slots = 0 }
        if world.gone or bag > 5 and not world.bank then return { slots = found.slots } end
        return found
    end
    local function item(bag, slot)
        if bag == -2 or bag == -3 then -- The bags in the bank's own slots.
            local tab = world.bank and world.boxes[(bag == -2 and 5 or 14) + slot]
            return tab and tab.bag and { tab.bag }
        end
        return box(bag)[slot]
    end
    local function wornAt(slot)
        client.reads = client.reads + 1
        if world.gone then return nil end
        if slot >= 31 then return (world.boxes[slot - 30] or {}).bag end
        return world.worn[slot]
    end
    local function tabs(kind) return world.tabs[kind == 0 and "Character" or "Account"] end

    -- Where the item of a set is: worn, in a bag or in the bank. The number means nothing to an addon.
    local spots = {}
    local function locate(id, slot)
        local spot
        if world.worn[slot] == id then spot = { isPlayer = true, slot = slot } end
        for bag, content in pairs(world.boxes) do
            for place, entry in pairs(content) do
                if type(place) == "number" and entry[1] == id then
                    spot = { isPlayer = bag <= 5, isBank = bag > 5, isBags = true, bag = bag, slot = place }
                end
            end
        end
        if not spot then return nil end
        spots[#spots + 1] = spot
        return #spots
    end
    local function set(id)
        for _, one in ipairs(world.sets) do if one.id == id then return one end end
    end

    local api = {
        GetTime = function() return world.clock end,
        GetServerTime = function() return math.floor(world.time) end,
        InCombatLockdown = function() return world.combat end,
        UnitGUID = function() return world.id end,
        UnitName = function() return world.first, world.last end,
        UnitClass = function() return "Localized class", world.class, 1 end,
        UnitRace = function() return "Localized race", world.race, 1 end,
        UnitFactionGroup = function() return "Alliance", "Localized faction" end,
        UnitLevel = function() return world.level end,
        GetMoney = function() return world.gone and 0 or world.money end,
        GetNumSpecGroups = function() return world.specs end,
        GetInventoryItemID = function(_, slot) return wornAt(slot) end,
        GetInventoryItemLink = function(_, slot)
            local id = wornAt(slot)
            return id and not noLink(id) and link(id) or nil
        end,
        EquipmentManager_GetLocationData = function(location) return spots[location] end,
        ["C_SpecializationInfo.GetActiveSpecGroup"] = function() return world.spec end,
        ["C_SpecializationInfo.GetCombatConfigIDForSpecGroup"] = function(spec) return world.points[spec] and 700 + spec end,
        ["C_Traits.GetConfigInfo"] = function(config) return { ID = config, treeIDs = { 900 } } end,
        ["C_Traits.ConfigHasStagedChanges"] = function() return world.editing or false end,
        ["C_Traits.GetGroupDisplayInfoByTreeID"] = function(tree)
            assert(tree == 900)
            local out = {}
            for i, name in ipairs(world.trees) do out[i] = { groupID = 40 + i, displayName = name } end
            return out
        end,
        ["C_Traits.GetGroupCurrencyInfo"] = function(config, groups)
            local out = {}
            for i = #groups, 1, -1 do
                local points = world.points[config - 700][groups[i] - 40]
                if points > 0 then
                    out[#out + 1] = { traitNodeGroupID = groups[i], currencyInfos = { { spent = points } } }
                end
            end
            return out
        end,
        ["C_Item.IsItemDataCachedByID"] = function(id) return not world.notLoaded[id] end,
        ["C_Item.RequestLoadItemDataByID"] = function(id)
            client.asked = client.asked or {}
            client.asked[id] = (client.asked[id] or 0) + 1
        end,
        ["C_Container.GetContainerNumSlots"] = function(bag) return box(bag).slots end,
        ["C_Container.HasContainerItem"] = function(bag, slot) return item(bag, slot) ~= nil end,
        ["C_Container.GetContainerItemID"] = function(bag, slot) return (item(bag, slot) or {})[1] end,
        ["C_Container.ContainerIDToInventoryID"] = function(bag) return 30 + bag end,
        ["C_Container.GetContainerItemInfo"] = function(bag, slot)
            local entry = item(bag, slot)
            if not entry or world.notLoaded[entry[1]] == "no info" then return nil end
            return {
                itemID = entry[1], stackCount = entry.count or 1, isBound = entry.bound or false,
                hyperlink = not noLink(entry[1]) and link(entry[1]) or nil,
            }
        end,
        -- At its most misleading: these say the same whether the bank is open or not.
        ["C_Bank.CanViewBank"] = function(kind) return tabs(kind) ~= nil end,
        ["C_Bank.FetchBankLockedReason"] = function() return world.lock end,
        ["C_Bank.FetchPurchasedBankTabData"] = function(kind)
            local out = {}
            for i, bag in ipairs(tabs(kind) or {}) do out[i] = { ID = bag, bankType = kind } end
            return out
        end,
        ["C_EquipmentSet.GetEquipmentSetIDs"] = function()
            local out = {}
            for i, one in ipairs(world.sets) do out[i] = one.id end
            return out
        end,
        ["C_EquipmentSet.GetEquipmentSetInfo"] = function(id)
            local one, on = set(id), true
            for slot, piece in pairs(one.items) do on = on and world.worn[slot] == piece end
            return one.name, 1, id, on
        end,
        ["C_EquipmentSet.GetItemIDs"] = function(id) return set(id).items end,
        ["C_EquipmentSet.GetIgnoredSlots"] = function(id) return set(id).ignored end,
        ["C_EquipmentSet.GetItemLocations"] = function(id)
            local out = {}
            for slot, piece in pairs(set(id).items) do out[slot] = locate(piece, slot) or -1 end
            return out
        end,
    }
    client.api = api

    local spaces = {}
    for name, call in pairs(api) do
        local space, key = name:match("^(.-)%.(.+)$")
        local home = env
        if space then
            home = spaces[space] or {}
            spaces[space], env[space] = home, home
        end
        if not world.absent[name] then
            home[key or name] = function(...)
                if world.hidden[name] then return SECRET, SECRET, SECRET end
                return call(...)
            end
        end
    end
    local function strict(space)
        return function(_, name)
            local full = space and space .. "." .. name or name
            if world.absent[full] then return nil end
            error("the addon used " .. full .. ", which this client does not have", 2)
        end
    end
    for space, home in pairs(spaces) do setmetatable(home, { __index = strict(space) }) end

    env.C_Timer = { After = function(seconds, call)
        assert(seconds >= 0)
        client.timers[#client.timers + 1] = { at = world.clock + seconds, call = call }
    end }
    env.Enum = {
        BagIndex = {
            Accountbanktab = -3, Characterbanktab = -2, Keyring = -1, Backpack = 0, Bag_1 = 1, ReagentBag = 5,
            CharacterBankTab_1 = 6, CharacterBankTab_9 = 14, AccountBankTab_1 = 15, AccountBankTab_9 = 23,
        },
        BankType = { Character = 0, Guild = 1, Account = 2 },
        PlayerInteractionType = { Banker = 8, GuildBanker = 10, CharacterBanker = 67, AccountBanker = 68 },
    }
    env.Constants = { CharacterNameSeparatorConsts = { CHARACTERNAME_SURNAME_SEPARATOR = " " } }
    env.issecretvalue = function(value) return rawequal(value, SECRET) end
    env.print = function(line) client.chat[#client.chat + 1] = line end
    env.CreateFrame = function(kind)
        assert(kind == "Frame")
        return {
            RegisterEvent = function(_, event) client.events[event] = true return true end,
            RegisterUnitEvent = function(_, event, unit)
                assert(unit == "player")
                client.events[event] = true
                return true
            end,
            SetScript = function(_, name, call)
                assert(name == "OnEvent", "nothing may run on every frame")
                handler = call
            end,
        }
    end
    env._G = env
    setmetatable(env, { __index = function(_, name)
        if STANDARD[name] then return _G[name] end
        if name == "GearLedgerDB" then return nil end
        return strict()(nil, name)
    end })
    setfenv(assert(loadfile(ROOT .. "GearLedger.lua")), env)()
    client.env = env

    function client.fire(event, ...)
        assert(client.events[event], event)
        handler(nil, event, ...)
    end
    local fire = client.fire

    function client.wait(seconds)
        local finish = world.clock + seconds
        while true do
            local first
            for i, timer in ipairs(client.timers) do
                if timer.at <= finish and (not first or timer.at < client.timers[first].at) then first = i end
            end
            if not first then break end
            local timer = table.remove(client.timers, first)
            world.time = world.time + math.max(0, timer.at - world.clock)
            world.clock = math.max(world.clock, timer.at)
            timer.call()
        end
        world.time, world.clock = world.time + finish - world.clock, finish
    end

    -- What the player does.
    function client.put(bag, slot, entry)
        world.boxes[bag][slot] = entry
        fire("BAG_UPDATE", bag)
        fire("BAG_UPDATE_DELAYED")
    end
    function client.wear(slot, id)
        for bag = 0, 4 do
            for place, entry in pairs(world.boxes[bag] or {}) do
                if type(place) == "number" and entry[1] == id then
                    world.boxes[bag][place] = world.worn[slot] and { world.worn[slot], bound = true } or nil
                    fire("BAG_UPDATE", bag)
                end
            end
        end
        world.worn[slot] = id
        fire("PLAYER_EQUIPMENT_CHANGED", slot, id == nil)
        fire("UNIT_INVENTORY_CHANGED", "player")
        fire("BAG_UPDATE_DELAYED")
    end
    function client.useSet(name)
        for _, one in ipairs(world.sets) do
            if one.name == name then
                for slot, id in pairs(one.items) do
                    if world.worn[slot] ~= id then client.wear(slot, id) end
                    client.wait(.1)
                end
                fire("EQUIPMENT_SWAP_FINISHED", true, one.id)
            end
        end
    end
    function client.switchTo(spec)
        local before = world.spec
        world.spec = spec
        fire("ACTIVE_TALENT_GROUP_CHANGED", spec, before)
        fire("PLAYER_TALENT_UPDATE")
    end
    function client.openBank(kind)
        world.bank = true
        fire("PLAYER_INTERACTION_MANAGER_FRAME_SHOW", kind or 8)
        fire("BANKFRAME_OPENED")
    end
    function client.closeBank()
        world.bank = false
        fire("BANKFRAME_CLOSED")
        fire("PLAYER_INTERACTION_MANAGER_FRAME_HIDE", 8)
    end
    function client.fight(on)
        world.combat = on
        if not on then fire("PLAYER_REGEN_ENABLED") end
    end
    function client.loaded(id, worked)
        if worked then world.notLoaded[id] = nil end
        fire("ITEM_DATA_LOAD_RESULT", id, worked)
    end
    function client.say(command)
        assert(env.SLASH_GEARLEDGER1 == "/gearledger")
        client.chat = {}
        env.SlashCmdList.GEARLEDGER(command or "")
        return table.concat(client.chat, "\n")
    end

    function client.me() return env.GearLedgerDB.characters[world.id] end
    function client.worn(spec) return ids(client.me().specs[spec].worn) end

    -- /reload and logout look the same to an addon. Returns what the game reads next time.
    function client.save(goneEarly)
        world.gone = goneEarly or false
        fire("PLAYER_LEAVING_WORLD")
        world.gone = true
        for bag = 0, 4 do fire("BAG_UPDATE", bag) end
        fire("PLAYER_EQUIPMENT_CHANGED", 1, true)
        fire("PLAYER_LOGOUT")
        world.gone = false
        client.text = "\nGearLedgerDB = " .. serialize(env.GearLedgerDB, "") .. "\n"
        local loaded = {}
        setfenv(assert(loadstring(client.text)), loaded)()
        return loaded.GearLedgerDB
    end

    fire("PLAYER_LOGIN")
    fire("PLAYER_ENTERING_WORLD", true, false)
    return client
end

-- A session in the main spec's gear, a little after login.
local function play(changes, saved)
    local world = newWorld(changes)
    local client = login(world, saved)
    client.wait(5)
    return client, world
end

local function clean(client)
    local said = client.say()
    assert(not said:find("Could not", 1, true), said)
end

---------------------------------------------------------------------------
-- Every part of the format

local client, world = play()
client.openBank()
client.wait(1)
same(client.chat, { "|cffffd55aGearLedger|r  Bank and account bank recorded." }, "one line for the bank")
client.closeBank()
client.wait(600)
client.switchTo(2)
client.wait(3)
client.useSet("Heal")
client.wait(2)
local bankAt = client.me().bank.at
local saved = client.save()

same(saved.format, 1)
same(saved.addon, version)
same(saved.savedAt, math.floor(world.time))
local me = saved.characters["Player-1-00000001"]
same({ me.name, me.surname, me.class, me.race, me.faction, me.level }, { "Madeup", "Example", "PALADIN", "Human", "Alliance", 60 })
same({ me.seenAt, me.money, me.specCount, me.activeSpec }, { saved.savedAt, 1234567, 2, 2 })
same(me.specs[1].trees, { { name = "Holy", points = 0 }, { name = "Protection", points = 31 }, { name = "Retribution", points = 20 } })
same(me.specs[2].trees, { { name = "Holy", points = 31 }, { name = "Protection", points = 20 }, { name = "Retribution", points = 0 } })
same(ids(me.specs[1].worn), TANK, "main spec")
same(ids(me.specs[2].worn), HEAL, "off spec")
assert(me.specs[1].wornAt < me.specs[2].wornAt and me.specs[2].wornAt == saved.savedAt)
same(me.specs[1].worn[1], "item:12640:1503:::::::60:65:::::", "an enchant, without color and name")
same(me.equipped, { at = saved.savedAt, items = me.specs[2].worn })
same(me.equipped.items[1], "item:7934::::::::60:66:::1:12690::", "a random suffix")
same(me.bags.at, saved.savedAt)
same(me.bags.containers[-1], { slots = 32, items = { { link = me.bags.containers[-1].items[1].link, bound = true } } })
same(me.bags.containers[0].items[3].count, 20)
same(me.bags.containers[0].items[3].bound, nil)
same(me.bags.containers[0].bag, nil)
same(ids({ me.bags.containers[1].bag }), { 14156 })
same(ids({ me.bags.containers[1].items[7].link }), { 12422 }, "the gear that was taken off")
same(me.bags.containers[5], nil, "a slot without a bag")
same({ me.bank.at, me.bank.containers[6].items[1].count }, { bankAt, 7 })
same(ids({ me.bank.containers[7].bag, me.bank.containers[7].items[16].link }), { 10050, 2512 })
same(me.bank.containers[8], nil)
same(saved.accountBank.containers[15].items[4].count, 3)
same(me.sets.at, saved.savedAt)
same({ me.sets.list[1].id, me.sets.list[1].name, me.sets.list[2].id }, { 0, "Tank", 3 })
same(me.sets.list[2].items[5], { id = 14154, link = me.equipped.items[5] }, "a set's item that is worn")
same(me.sets.list[1].items[5], { id = 12422, link = me.bags.containers[1].items[7].link }, "a set's item in a bag")
same(me.sets.list[1].ignored, { [4] = true, [19] = true })
-- Each table is in the saved data once, so nothing depends on how the game writes one it meets again.
local met = {}
local function once(record)
    for key, value in pairs(record) do
        if type(value) == "table" then
            assert(not met[value], "in the saved data twice: " .. tostring(key))
            met[value] = true
            once(value)
        end
    end
end
once(client.me())
clean(client)

-- A second character shares the account bank and leaves the first one alone.
local other = play({
    id = "Player-1-00000002", first = "Placeholder", last = "", class = "HUNTER", race = "NightElf", level = 9,
    specs = 1, points = {}, sets = {}, worn = { [0] = 2512, [16] = 7941 },
    boxes = { [0] = { slots = 16, [1] = { 6948 } }, [6] = { slots = 24 }, [15] = { slots = 24, [4] = { 13468, count = 2 } } },
    tabs = { Character = { 6 }, Account = { 15 } },
}, saved)
other.openBank()
other.wait(3)
other.closeBank()
local both = other.save()
same(both.characters["Player-1-00000001"], me, "the first character")
same(both.accountBank.containers[15].items[4].count, 2)
local second = both.characters["Player-1-00000002"]
same({ second.name, second.surname, second.specCount }, { "Placeholder", nil, 1 })
same(second.specs, { { worn = second.equipped.items, wornAt = both.savedAt } }, "no talents and no sets yet")
same(ids(second.equipped.items), { [0] = 2512, [16] = 7941 })
same(second.sets, nil)
same(second.bank.containers, { [6] = { slots = 24, items = {} } }, "an empty bank, seen twice")
clean(other)

local example = os.getenv("GEARLEDGER_EXAMPLE")
if example and example ~= "" then
    local file = assert(io.open(example, "wb"))
    file:write(other.text)
    file:close()
end

---------------------------------------------------------------------------
-- Gear per spec, in every order people do it

local function by_hand(session, gear, pause)
    for slot, id in pairs(gear) do
        session.wear(slot, id)
        session.wait(pause)
    end
end

-- Switch, then swap by hand.
client, world = play()
same(client.worn(1), TANK, "recorded soon after the first login")
client.switchTo(2)
client.wait(30)
by_hand(client, HEAL, 50)
client.wait(60)
same(client.worn(2), nil, "gear that was only just put on")
client.wait(20)
same(client.worn(2), HEAL)
same(client.worn(1), TANK)

-- Swap for the way back, then switch. Neither record takes the other's gear.
client.useSet("Tank")
client.wait(110)
client.switchTo(1)
client.wait(1300)
same({ client.worn(1), client.worn(2) }, { TANK, HEAL })
-- Early, with gear that is on record for the other spec: there is time.
client.useSet("Heal")
client.wait(550)
same(client.worn(1), TANK)
client.switchTo(2)
client.wait(2)
same({ client.worn(1), client.worn(2) }, { TANK, HEAL })
same(client.me().specs[2].wornAt, client.me().equipped.at)
clean(client)

-- Swap, then switch, for the first time. It counts two minutes after the last change.
client, world = play()
client.useSet("Heal")
client.wait(20)
client.switchTo(2)
client.wait(60)
same({ client.worn(1), client.worn(2) }, { TANK }, "just before it counts")
client.wait(65)
same({ client.worn(1), client.worn(2) }, { TANK, HEAL })

-- Switch and never swap: the same gear in both.
client, world = play()
client.switchTo(2)
client.wait(590)
same(client.worn(2), nil, "the main spec's gear is still on")
client.wait(20)
same({ client.worn(1), client.worn(2) }, { TANK, TANK })

-- Switch twice quickly, before and after the addon has looked, and with a piece changed.
for _, pause in ipairs({ .1, 4 }) do
    client, world = play()
    client.switchTo(2)
    client.wait(pause)
    client.switchTo(1)
    client.wait(1300)
    same({ client.worn(1), client.worn(2) }, { TANK })
    client.switchTo(2)
    client.wear(1, HEAL[1])
    client.wait(pause)
    client.switchTo(1)
    client.wait(pause)
    client.wear(1, TANK[1])
    client.wait(1300)
    same({ client.worn(1), client.worn(2) }, { TANK })
    clean(client)
end

-- Logout right after a switch keeps both records, and so does each /reload on the way.
client, world = play()
client.switchTo(2)
saved = client.save()
same(ids(saved.characters[world.id].specs[1].worn), TANK)
same(saved.characters[world.id].specs[2].worn, nil)
same(saved.characters[world.id].activeSpec, 2)
client = login(world, saved)
client.wait(300)
same(client.worn(2), nil, "still the main spec's gear")
client.useSet("Heal")
client.wait(1)
same({ client.worn(1), client.worn(2) }, { TANK, HEAL }, "a set put on after the switch counts at once")
client.useSet("Tank")
client.wait(5)
client.switchTo(1)
saved = client.save()
same(ids(saved.characters[world.id].specs[2].worn), HEAL, "logout right after switching back")
client = login(world, saved)
client.switchTo(2)
client.wait(1)
client.wear(1, HEAL[1])
client.wait(1)
client = login(world, client.save())
by_hand(client, HEAL, 1)
client = login(world, client.save())
client.wait(3)
same({ client.worn(1), client.worn(2) }, { TANK, HEAL })
clean(client)

-- A swap that did not work out is not a finished swap.
client, world = play()
client.switchTo(2)
client.wear(1, HEAL[1])
client.fire("EQUIPMENT_SWAP_FINISHED", false, 3)
client.wait(30)
client.fire("EQUIPMENT_SWAP_FINISHED", true, 3)
client.wait(30)
same(client.worn(2), nil, "one piece of the set is not the set")

-- Combat in between: nothing is read and nothing recorded until it is over.
client, world = play()
client.switchTo(2)
client.fight(true)
local reads, before = client.reads, show(client.me())
client.wait(300)
client.wear(16, HEAL[16])
client.put(0, 5, { 14047, count = 4 })
client.fire("EQUIPMENT_SETS_CHANGED")
client.wait(900)
same(client.reads, reads, "reads in combat")
same(show(client.me()), before, "the record in combat")
client.fight(false)
client.wait(2)
same(client.me().bags.containers[0].items[5].count, 4)
same(client.worn(2), nil, "one new weapon since the switch")
client.useSet("Heal")
client.wait(2)
same({ client.worn(1), client.worn(2) }, { TANK, HEAL })
clean(client)

-- One piece an hour later.
client, world = play()
client.wait(3600)
client.wear(8, 7933)
client.wait(100)
same({ client.worn(1)[8], ids(client.me().equipped.items)[8] }, { TANK[8], 7933 })
client.wait(30)
same(client.worn(1)[8], 7933)
-- A shirt alone changes nothing about whose gear it is.
client.wear(4, 14154)
client.wait(1)
same(client.worn(1)[4], 14154)

-- With one spec there is nothing to mix up.
client, world = play({ specs = 1 })
client.wear(1, HEAL[1])
client.wait(1)
same(client.worn(1)[1], HEAL[1])

-- Nothing on at all is never a spec's gear.
client, world = play()
world.worn = {}
client.fire("PLAYER_EQUIPMENT_CHANGED", 1, true)
client.wait(1300)
same({ client.me().equipped.items, client.worn(1) }, { {}, TANK })

---------------------------------------------------------------------------
-- Unknown is not empty

-- A bank that is not open keeps its last state, whatever else happens.
client, world = play()
client.openBank()
client.closeBank()
local bank, account = show(client.me().bank), show(client.env.GearLedgerDB.accountBank)
client.put(6, 2, { 14047 })
client.put(15, 2, { 14047 })
client.fire("PLAYERBANKSLOTS_CHANGED", 1)
client.wait(60)
same({ show(client.me().bank), show(client.env.GearLedgerDB.accountBank) }, { bank, account })
saved = client.save()
same(show(saved.characters[world.id].bank), bank)
client = login(world, saved)
client.wait(60)
same(show(client.me().bank), bank, "after the next login")

-- What moves while the bank is open is there when it closes a moment later.
client.openBank()
client.put(7, 1, { 14155 })
client.put(15, 1, { 12360, count = 2 })
client.closeBank()
same(ids({ client.me().bank.containers[7].items[1].link }), { 14155 })
same(client.env.GearLedgerDB.accountBank.containers[15].items[1].count, 2)

-- A bank that opens before its contents arrive, or that is locked or not to be seen here.
bank = show(client.me().bank)
local content = world.boxes
world.boxes = { [-1] = content[-1], [0] = content[0], [1] = content[1], [6] = { slots = 24 }, [7] = { slots = 16 }, [15] = { slots = 0 } }
client.openBank()
client.wait(1)
client.closeBank()
same(show(client.me().bank), bank)
world.boxes = content
world.lock = 1
client.openBank()
client.wait(30)
client.closeBank()
world.lock = nil
world.tabs.Character = nil
client.openBank(68)
client.wait(3)
client.closeBank()
same(show(client.me().bank), bank, "only the account bank was shown")
world.tabs.Character = {}
client.openBank()
client.wait(30)
client.closeBank()
same(show(client.me().bank), bank, "no tabs yet")
clean(client)

-- Items the client has not loaded: the container waits, then is complete.
client, world = play({ notLoaded = { [13446] = "no link", [14154] = "no info", [12640] = "no link", [12360] = "no link" } })
same({ client.me().bags, client.me().equipped, client.me().specs[1].worn }, {}, "nothing half full")
same({ client.asked[13446], client.asked[14154], client.asked[12640] }, { 1, 1, 1 })
client.loaded(13446, true)
client.loaded(12640, true)
client.wait(1)
same(client.me().bags, nil)
same(client.worn(1), TANK)
client.loaded(14154, true)
client.wait(1)
same(ids({ client.me().bags.containers[1].items[2].link }), { 13446 })
client.openBank()
client.wait(3)
client.closeBank()
same(client.me().bank, nil, "a bank that closed before its items were loaded")
client.openBank()
client.loaded(12360, false)
client.wait(1)
same(client.me().bank.containers[6].items[1], { link = "item:12360", count = 7 }, "an item the client cannot load")
client.closeBank()
clean(client)
-- One item the client never gets to does not hold up a whole bag for good.
client, world = play({ notLoaded = { [6948] = "no answer" } })
same(client.me().bags, nil)
client.wait(30)
same(ids({ client.me().bags.containers[0].items[1].link }), { 6948 })

-- The last moment. What changed just before is in the file. A client that has let go of its data changes nothing.
for _, early in ipairs({ false, true }) do
    client, world = play()
    client.wear(8, 7933)
    client.put(0, 9, { 13446, count = 3 })
    world.money = 99
    client.fire("PLAYER_MONEY")
    saved = client.save(early)
    me = saved.characters[world.id]
    same(ids(me.equipped.items)[8], early and TANK[8] or 7933)
    same(me.bags.containers[0].items[9] and 3, not early and 3 or nil)
    same(me.money, early and 1234567 or 99)
    same(me.seenAt, saved.savedAt)
    assert(early == (me.equipped.at < saved.savedAt) and early == (me.bags.at < saved.savedAt))
end
-- In combat only what is known to be unchanged gets the time of the logout.
client, world = play()
client.wait(100)
client.fight(true)
client.put(0, 9, { 13446, count = 3 })
saved = client.save()
me = saved.characters[world.id]
assert(me.equipped.at == saved.savedAt and me.specs[1].wornAt == saved.savedAt and me.bags.at < saved.savedAt)
same(me.bags.containers[0].items[9], nil)

-- Talents that are being edited, and sets that have not arrived or are gone.
client, world = play()
world.editing, world.points = true, { { 5, 5, 5 }, { 31, 20, 0 } }
client.fire("PLAYER_TALENT_UPDATE")
client.wait(10)
same(client.me().specs[1].trees[2].points, 31)
world.editing = false
client.fire("TRAIT_CONFIG_UPDATED", 701)
client.wait(1)
same(client.me().specs[1].trees[2].points, 5)
local sets = world.sets
world.sets = {}
client = login(world, client.save())
client.wait(30)
same(#client.me().sets.list, 2)
world.sets = sets
client.fire("EQUIPMENT_SETS_CHANGED")
client.wait(1)
world.sets = {}
client.fire("EQUIPMENT_SETS_CHANGED")
client.wait(5)
same(client.me().sets.list, {}, "the last set was deleted")

---------------------------------------------------------------------------
-- Cheap

client, world = play()
client.wait(5)
reads, client.boxReads = client.reads, {}
client.wait(7200)
same(client.reads, reads, "reads while nothing happens")
for _ = 1, 300 do -- Three seconds of looting: a look every half second, at one bag and what is worn.
    client.fire("BAG_UPDATE", 0)
    client.fire("UNIT_INVENTORY_CHANGED", "player")
    client.fire("BAG_UPDATE_DELAYED")
    client.wait(.01)
end
client.wait(5)
same(client.boxReads, { [0] = client.boxReads[0] }, "only the bag that changed")
assert(client.boxReads[0] <= 6 * (1 + 2 * 16), client.boxReads[0])
assert(client.reads - reads - client.boxReads[0] <= 6 * 40, client.reads - reads)

---------------------------------------------------------------------------
-- One broken function costs its own part and is named

local function exercise(changes)
    local session, place = play(changes)
    place.notLoaded[13446] = "no info"
    session.put(1, 2, { 13446 })
    session.wait(1)
    session.loaded(13446, true)
    session.openBank()
    session.wait(5)
    session.closeBank()
    session.switchTo(2)
    session.useSet("Heal")
    session.wait(5)
    local said = session.say()
    local ok, record = pcall(session.me)
    session.save()
    return said, ok and record or {}, session
end

local PARTS = { "money", "specs", "equipped", "bags", "bank", "sets" }
local LOST = { -- What goes with each function. Nothing listed: the whole character, who then has no name or time.
    GetMoney = "money", GetNumSpecGroups = "worn trees", GetInventoryItemID = "equipped worn bags sets",
    GetInventoryItemLink = "equipped worn bags sets", EquipmentManager_GetLocationData = "sets",
    ["C_SpecializationInfo.GetActiveSpecGroup"] = "worn trees",
    ["C_SpecializationInfo.GetCombatConfigIDForSpecGroup"] = "trees",
    ["C_Traits.GetConfigInfo"] = "trees", ["C_Traits.ConfigHasStagedChanges"] = "trees",
    ["C_Traits.GetGroupDisplayInfoByTreeID"] = "trees", ["C_Traits.GetGroupCurrencyInfo"] = "trees",
    ["C_Item.IsItemDataCachedByID"] = "equipped worn bags bank sets",
    ["C_Container.GetContainerNumSlots"] = "bags bank", ["C_Container.HasContainerItem"] = "bags bank",
    ["C_Container.GetContainerItemInfo"] = "bags bank", ["C_Container.ContainerIDToInventoryID"] = "bags",
    ["C_Bank.CanViewBank"] = "bank", ["C_Bank.FetchBankLockedReason"] = "bank",
    ["C_Bank.FetchPurchasedBankTabData"] = "bank",
    ["C_EquipmentSet.GetEquipmentSetIDs"] = "sets", ["C_EquipmentSet.GetEquipmentSetInfo"] = "sets",
    ["C_EquipmentSet.GetItemIDs"] = "sets", ["C_EquipmentSet.GetItemLocations"] = "sets",
    ["C_EquipmentSet.GetIgnoredSlots"] = "sets",
}
local QUIET = { -- Without these it still works, or only waits longer for an item.
    InCombatLockdown = true, GetTime = true,
    ["C_Item.RequestLoadItemDataByID"] = true, ["C_Container.GetContainerItemID"] = true,
}
for name in pairs(play().api) do
    for _, trouble in ipairs({ "absent", "hidden" }) do
        if not (QUIET[name] and trouble == "hidden") then
            local said, record, session = exercise({ [trouble] = { [name] = true } })
            if not QUIET[name] then
                local why = name .. (trouble == "absent" and " is missing" or " is hidden by the game")
                assert(said:find(why, 1, true) or name == "GetServerTime", name .. "\n" .. said)
            end
            if LOST[name] or QUIET[name] and name ~= "GetTime" then
                local lost = LOST[name] or ""
                for _, part in ipairs(PARTS) do
                    assert(lost:find(part, 1, true) or record[part], trouble .. " " .. name .. " took " .. part)
                end
                assert(lost:find("trees") or record.specs[1].trees, name .. " took the talents")
                assert(lost:find("worn") or name == "C_EquipmentSet.GetEquipmentSetInfo"
                    or ids(record.specs[1].worn)[1] == TANK[1] and ids(record.specs[2].worn)[1] == HEAL[1], name .. " took the gear")
            end
            assert(session.text and not session.text:find("userdata"))
        end
    end
end
-- A field the game hides inside an item.
client, world = play()
local info = client.env.C_Container.GetContainerItemInfo
client.env.C_Container.GetContainerItemInfo = function(...)
    local item = info(...)
    if item then item.isBound = SECRET end
    return item
end
before = show(client.me().bags.containers)
client.put(0, 7, { 14047 })
client.wait(2)
same(show(client.me().bags.containers), before)
assert(client.say():find("Could not read bags: isBound is hidden by the game", 1, true))
client.save()

---------------------------------------------------------------------------
-- Names, a file of another format, and what /gearledger says

same({ play({ first = "Madeup Example", last = "" }).me().surname }, { "Example" }, "both names in one")
same({ play({ last = false }).me().surname }, {}, "no surname")
same(play(nil, { format = 99, characters = { x = 1 } }).env.GearLedgerDB.characters.x, nil)
same(play(nil, "broken").env.GearLedgerDB.format, 1)

client, world = play()
client.wait(300)
client.switchTo(2)
client.wait(2)
local lines = client.say()
assert(lines:find("Spec 1 (0/31/20): 5 items, just now.", 1, true), lines)
assert(lines:find("Spec 2 (31/20/0): no gear recorded yet. What you wear now counts in 10 min.", 1, true), lines)
assert(lines:find("Bags: 9 items, just now.", 1, true), lines)
assert(lines:find("Bank: never seen. Open your bank once.", 1, true), lines)
assert(lines:find("Account bank: never seen. Open your bank once.", 1, true), lines)
client.openBank()
client.closeBank()
client.wait(3 * 3600)
lines = client.say()
assert(lines:find("Bank: 2 items, 3 h ago.", 1, true), lines)
assert(lines:find("Account bank: 1 item, 3 h ago.", 1, true), lines)
clean(client)

print("GearLedger smoke test passed")
