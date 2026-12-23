-- SPDX-License-Identifier: MIT
-- Run from the repository root with Lua 5.1. The game never loads this file.
local root = "addons/RevelationTimers/"
local function read(path)
    local file = assert(io.open(root .. path, "rb"))
    local contents = file:read("*a")
    file:close()
    return contents
end

local toc = read("RevelationTimers.toc")
local saved = assert(toc:match("## SavedVariablesPerCharacter:%s*(%w+)"))
local script = assert(toc:match("\n([%w_]+%.lua)"))
local sound = "Interface\\AddOns\\RevelationTimers\\Revelation.ogg"
assert(read("Revelation.ogg"):sub(1, 4) == "OggS")

-- Stub only the registration and preview APIs. Live aura data stays client-side.
local function start(class, rejected)
    local events, slots, chat = {}, {}, {}
    local state = { slots = slots, chat = chat, combat = false, plays = 0 }
    local function noop() end
    local frame = {}
    for _, method in ipairs({
        "SetSize", "SetFrameStrata", "SetMovable", "SetClampedToScreen", "ClearAllPoints",
        "SetAllPoints", "SetPoint", "EnableMouse", "RegisterForDrag", "SetTexCoord",
        "SetTexture", "SetFont", "SetTextColor", "SetShadowColor", "SetShadowOffset", "SetText",
    }) do frame[method] = noop end

    local function create()
        return setmetatable({}, { __index = frame })
    end
    frame.CreateTexture, frame.CreateFontString = create, create
    function frame:RegisterEvent(event) events[event] = self end
    function frame:SetScript(name, callback) self[name] = callback end
    function frame:Show() self.visible = true end
    function frame:Hide() self.visible = false end
    function frame:SetUnit(unit) self.unit = unit end
    function frame:AddAuraSlot(key, filter, options)
        if key == rejected then error("Slot unavailable") end
        self.filter, self.filters = filter, options.candidateFilters
        slots[key] = self
        return self
    end
    function frame:SetAuraSlotEnabled(key, enabled) slots[key].active = enabled end
    function frame:SetEnabled(enabled) self.enabled = enabled end

    local env = setmetatable({
        [saved] = { muted = true },
        SlashCmdList = {},
        UIParent = create(),
        GameFontNormal = { GetFont = function() return "font" end },
        UnitClass = function() return class, class end,
        InCombatLockdown = function() return state.combat end,
        CreateFrame = create,
        GetTime = function() return 0 end,
        GetInventoryItemLink = function() return "item:1:8217:0" end,
        print = function(line) chat[#chat + 1] = line end,
        AuraContainerSortMethod = { Default = 1 },
        AuraContainerSortDirection = { Normal = 1 },
        Enum = { UnitAuraSoundTrigger = { Added = 1 } },
        C_Timer = { After = function(seconds, callback)
            state.seconds, state.hide = seconds, callback
        end },
        C_UnitAuras = {
            AddAuraSound = function(_, options) state.sound = options return 1 end,
            RemoveAuraSound = function() state.sound = nil end,
        },
        PlaySoundFile = function(path)
            state.plays = state.plays + 1
            return path == sound
        end,
    }, { __index = _G })
    setfenv(assert(loadfile(root .. script)), env)()
    state.command = env.SlashCmdList.REVELATIONTIMERS
    state.alias, state.db = env.SLASH_REVELATIONTIMERS1, env[saved]
    local login = events.PLAYER_LOGIN
    if login then login:OnEvent("PLAYER_LOGIN") end
    return state
end

local function checkSlot(session, key, id)
    local slot = assert(session.slots[key], key)
    assert(slot.visible and slot.active and slot.enabled)
    assert(slot.unit == "player" and slot.filter == "HELPFUL")
    local ids = slot.filters.includeSpellIDs
    assert(ids[id] and next(ids, id) == nil and next(ids) == id)
    for filter in pairs(slot.filters) do assert(filter == "includeSpellIDs") end
end

assert(start("DRUID").command == nil)
local session = start("PALADIN")
assert(session.alias == "/revelation" and not session.sound)
checkSlot(session, "serenity", 1291103)
checkSlot(session, "revelation", 1323419)
checkSlot(session, "innervate", 29166)
session.command("sound")
assert(session.sound.spellID == 1323419 and session.sound.soundFileName == sound)
assert(session.plays == 1 and session.seconds == 5)
session.hide()
session.combat = true
session.command("mute")
assert(not session.db.muted and session.sound)
session.combat = false
session.command("mute")
assert(session.db.muted and not session.sound and session.plays == 1)

local partial = start("PALADIN", "revelation")
checkSlot(partial, "serenity", 1291103)
checkSlot(partial, "innervate", 29166)
partial.command("")
assert(table.concat(partial.chat, "\n"):find("Revelation unavailable", 1, true))
print("Revelation Timers smoke test passed")
