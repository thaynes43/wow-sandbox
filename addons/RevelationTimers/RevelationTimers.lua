-- SPDX-License-Identifier: MIT
-- WoW Forever. The client tracks the player's buffs and sounds Revelation only.
local _, class = UnitClass("player")
if class ~= "PALADIN" then return end
local REVELATION, ENCHANT = 1323419, 8217 -- Enchant ID is for item links only.
local FILE = "Interface\\AddOns\\RevelationTimers\\Revelation.ogg"
local SIZE, GAP = 46, 4
local STEP = SIZE + GAP
-- Keep the saved center on Revelation. Fallback textures are for /revelation only.
local auras = {
    { name = "Serenity",   id = 1291103,    x = -STEP, fallback = "Spell_Holy_DivineSpirit" },
    { name = "Revelation", id = REVELATION, x = 0,     fallback = "Spell_Holy_MindVision" },
    { name = "Innervate",  id = 29166,      x = STEP,  fallback = "Spell_Nature_Lightning" },
}
local PREVIEW_SECONDS, TENTHS_BELOW = 5, 5
local db, anchor, preview, dragging, soundID, soundError
local events = CreateFrame("Frame")
local function say(message)
    print("|cffffd55aRevelation|r  " .. message)
end

local function timerText(frame)
    local text = frame:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
    local font = GameFontNormal:GetFont()
    text:SetFont(font, 20, "OUTLINE")
    text:SetTextColor(1, 1, 1)
    text:SetShadowColor(0, 0, 0, 1)
    text:SetShadowOffset(1, -1)
    text:SetPoint("CENTER", frame, "CENTER", 0, 0)
    return text
end

-- The client owns the real timer, including refreshes and early consumption.
local function bindCountdown(frame, text)
    local formatter = C_StringUtil.CreateNumericRuleFormatter()
    local rounding = Enum.NumericRuleFormatRounding
    formatter:SetBreakpoints({
        { threshold = 0, format = "%.1f", rounding = rounding.Nearest },
        { threshold = TENTHS_BELOW, format = "%d", step = 1, rounding = rounding.Up },
    })
    local binding = C_DurationUtil.CreateDurationTextBinding()
    binding:SetFormatter(formatter)
    binding:SetUpdateInterval(0.1)
    frame:SetDurationText(text, { binding = binding })
end

-- Only the draggable preview has a simulated duration.
local function updatePreview(frame)
    local ticks = math.max(1, math.ceil((frame.endTime - GetTime()) * 10))
    if frame.ticks == ticks then return end
    frame.ticks = ticks
    local seconds = ticks / 10
    local value = seconds < TENTHS_BELOW and string.format("%.1f", seconds)
        or tostring(math.ceil(seconds))
    for _, aura in ipairs(auras) do aura.previewText:SetText(value) end
end

local function makeIcon(frame)
    frame:SetSize(SIZE, SIZE)
    pcall(frame.EnableMouse, frame, false)
    local icon = frame:CreateTexture(nil, "ARTWORK")
    icon:SetAllPoints(frame)
    icon:SetTexCoord(.07, .93, .07, .93)
    return icon
end

local function previewTexture(aura)
    if C_Spell and C_Spell.GetSpellTexture then
        local ok, texture = pcall(C_Spell.GetSpellTexture, aura.id)
        if ok and texture then return texture end
    end
    return "Interface\\Icons\\" .. aura.fallback
end

local function position()
    anchor:ClearAllPoints()
    anchor:SetPoint("CENTER", UIParent, "CENTER", db.x or 0, db.y or 110)
end

local function stopDrag()
    if not dragging then return end
    dragging = false
    anchor:StopMovingOrSizing()
    local x, y = anchor:GetCenter()
    local cx, cy = UIParent:GetCenter()
    if x and y and cx and cy then
        db.x, db.y = math.floor(x - cx + .5), math.floor(y - cy + .5)
        position()
    end
end

local function makeAnchor()
    anchor = CreateFrame("Frame", nil, UIParent)
    anchor:SetSize(SIZE + 2 * STEP, SIZE)
    anchor:SetFrameStrata("HIGH")
    anchor:SetMovable(true)
    anchor:SetClampedToScreen(true)
    position()
    preview = CreateFrame("Frame", nil, anchor)
    preview:Hide()
    preview:SetAllPoints(anchor)
    preview:SetFrameStrata("DIALOG")
    for _, aura in ipairs(auras) do
        local frame = CreateFrame("Frame", nil, preview)
        frame:SetPoint("CENTER", preview, "CENTER", aura.x, 0)
        aura.previewIcon = makeIcon(frame)
        aura.previewText = timerText(frame)
    end
    preview:SetScript("OnUpdate", updatePreview)
    preview:EnableMouse(true)
    preview:RegisterForDrag("LeftButton")
    preview:SetScript("OnDragStart", function()
        anchor:StartMoving()
        dragging = true
    end)
    preview:SetScript("OnDragStop", stopDrag)
    preview:SetScript("OnHide", stopDrag)
end

-- One independent slot per container. No caster filter, including for Innervate.
local function makeLive(aura)
    local key = aura.name:lower()
    local container = CreateFrame("AuraContainer", nil, UIParent, "CustomAuraContainerTemplate")
    container:SetFrameStrata("HIGH")
    container:SetSize(SIZE, SIZE)
    container:SetPoint("CENTER", anchor, "CENTER", aura.x, 0)
    if container.SetEditModePreviewEnabled then container:SetEditModePreviewEnabled(false) end
    container:SetUnit("player")
    local slot = container:AddAuraSlot(key, "HELPFUL", {
        candidateFilters = { includeSpellIDs = { [aura.id] = true } },
        sortMethod = AuraContainerSortMethod.Default,
        sortDirection = AuraContainerSortDirection.Normal,
        initializeFrame = function(frame)
            frame:ClearAllPoints()
            frame:SetPoint("CENTER", anchor, "CENTER", aura.x, 0)
            frame:SetIcon(makeIcon(frame))
            local text = timerText(frame)
            -- Keep this icon even if both native countdown options fail.
            if not pcall(bindCountdown, frame, text) then
                local ok, err = pcall(frame.SetDurationText, frame, text, {})
                if not ok then aura.timerError = tostring(err) end
            end
        end,
    })
    assert(slot, "Could not create the live aura slot")
    container:SetAuraSlotEnabled(key, true)
    container:SetEnabled(true)
    container:Show()
    aura.live = container
end

local function syncSound()
    if db.muted then
        if soundID then
            C_UnitAuras.RemoveAuraSound(soundID)
            soundID = nil
        end
        return
    end
    if soundID then return end
    soundID = C_UnitAuras.AddAuraSound(Enum.UnitAuraSoundTrigger.Added, {
        unitToken = "player", spellID = REVELATION, soundFileName = FILE,
        outputChannel = "Master", throttleSeconds = .4,
    })
    assert(soundID, "The game declined the sound registration")
end

local function setup()
    if not db or InCombatLockdown() then return end
    local ok, err = pcall(syncSound)
    soundError = not ok and tostring(err) or nil
    if not AuraContainerSortMethod or not AuraContainerSortDirection then return end
    for _, aura in ipairs(auras) do
        if not aura.live and not aura.visualError then
            ok, err = pcall(makeLive, aura)
            if not ok then aura.visualError = tostring(err) end
        end
    end
end

local function weaponStatus()
    local link = GetInventoryItemLink("player", 16)
    if not link then return "Main hand unavailable." end
    local enchant = link:match("item:%d+:(%d*):")
    if not enchant then return "Could not check " .. link .. "." end
    if tonumber(enchant) == ENCHANT then return link .. " has Revelation." end
    return link .. " does not have Revelation."
end

local testNumber = 0
SLASH_REVELATIONTIMERS1 = "/revelation"
SlashCmdList.REVELATIONTIMERS = function(input)
    if not db or InCombatLockdown() then
        say("Use /revelation out of combat.")
        return
    end
    local option = (input or ""):lower():match("^%s*(.-)%s*$")
    if option == "mute" then db.muted = true
    elseif option == "sound" then db.muted = false
    elseif option == "reset" then db.x, db.y = nil, nil; position()
    elseif option ~= "" then say("Use /revelation, /revelation mute, /revelation sound or /revelation reset."); return end
    setup()
    local readable, status = pcall(weaponStatus)
    say(readable and status or "Weapon check unavailable.")
    local states = {}
    for _, aura in ipairs(auras) do
        local state = not aura.live and "unavailable" or aura.timerError and "icon only" or "ready"
        states[#states + 1] = aura.name .. " " .. state
        if aura.visualError then say(aura.name .. "  " .. aura.visualError) end
        if aura.timerError then say(aura.name .. " countdown unavailable. " .. aura.timerError) end
        aura.previewIcon:SetTexture(previewTexture(aura))
    end
    say(table.concat(states, "  |  ") ..
        "  |  Chime " .. (soundID and "registered" or db.muted and "muted" or "unavailable"))
    if soundError then say(soundError) end
    if not db.muted then
        local ok, played = pcall(PlaySoundFile, FILE, "Master")
        if not ok or not played then say("The test sound could not play.") end
    end
    testNumber = testNumber + 1
    local number = testNumber
    preview.endTime = GetTime() + PREVIEW_SECONDS
    updatePreview(preview)
    preview:Show()
    C_Timer.After(PREVIEW_SECONDS, function() if number == testNumber then preview:Hide() end end)
end

events:RegisterEvent("PLAYER_LOGIN")
events:RegisterEvent("PLAYER_ENTERING_WORLD")
events:RegisterEvent("PLAYER_REGEN_ENABLED")
events:RegisterEvent("PLAYER_REGEN_DISABLED")
events:SetScript("OnEvent", function(_, event)
    if event == "PLAYER_LOGIN" then
        RevelationTimersDB = RevelationTimersDB or {}
        db = RevelationTimersDB
        makeAnchor()
    elseif event == "PLAYER_REGEN_DISABLED" then
        if preview then preview:Hide() end
        return
    end
    setup()
end)
