# Controls Reference

This document is the authoritative keymap for the client.

## Page focus

- `Alt+1` moves focus to the Chat Grid when connected.
- In the browser, `Alt+S` moves focus to the Settings button. Press `Enter` to open it. In Windows, use `Ctrl+,` or **Grid → Settings**.
- Close an open dialog to use either shortcut.

## Property editors

In property editors, moving to a setting reads its name and current value. Adjusting the selected setting reads only the new value. For example, stepping a door's unlock timeout from 10 to 11 seconds reads “11 seconds.” Validation errors still explain what needs to change.

Press Space on a property row or in its option list to hear help for the current selection. Numeric property help includes the range and step when defined. In a numeric editor, Up and Down move one step, and Page Up and Page Down move ten. Text fields and private PIN entry keep their typing controls.

For saved platforms and items, you can press adjustment keys again or move to another property while an edit is pending. Each step builds on the server's accepted value. A successful adjustment is spoken only while its property is selected.

## Touch Controls

- Touch controls appear automatically on coarse-pointer devices and can be shown or hidden from Settings.
- Tap a direction for one movement step; press and hold to continue moving.
- The directional buttons remain Up, Down, Left, and Right; menu screens may use those same directions for navigation.
- `Use` performs the current primary action; in menus it becomes `Select`.
- `Back` cancels or exits the current menu.
- `Chat` opens a native mobile text field and `Commands` opens a visual popup list of available commands.
- `Mute` and `Unmute` show and change the current microphone state.
- The control dock can be collapsed without covering the grid.

## Normal Mode

### Movement
- Use the arrow keys or WASD to walk. W, A, S and D act like Up, Left, Down and Right respectively, including for diagonals. Holding opposite directions cancels movement on that axis. Standard mode uses compass directions. In HRTF mode, movement is relative to your facing.
- `Q` / `E`: Turn facing left/right by 45 degrees in standard or HRTF mode; confirmed turns announce the new compass direction
- `Shift+K`, `Applications`, or `Shift+F10`: Open the command palette in supported modes
- `?`: Open help viewer
- `C`: Speak coordinates and any walls bordering the current square
- `F`: Announce your facing direction, one of eight compass directions
- `Escape`: Press once for disconnect prompt, press again to disconnect

### Users, Nickname, Chat
- `L`: Locate nearest user
- `Shift+L` lists users alphabetically. Press `Enter` to teleport to the selected user's location on any elevation if the destination platform has **Teleportable** turned on. Left/Right adjusts that user's volume.
- In the user list, press `Applications` or `Shift+F10` to open actions for the selected person. You can also right-click their displayed row or use **Actions** on the touch dock. **Mute voice for me** silences only their incoming voice. Choose **Unmute voice for me** to hear them again at their selected volume. Muted rows announce “voice muted for you.” Signed-in listeners' choices are remembered for this grid and account on this device.
- `U`: Speak connected users
- `N`: Edit nickname
- `/`: Start chat
- Each regular chat message plays a sound, including your own when it arrives.
- To message one online user, type `/msg Alex Hello` in chat, or press the apostrophe key during play and type `Alex Hello`. In chat, `'Alex Hello` works too. Match the full displayed nickname, ignoring case. Quote a name with spaces, for example `/msg "Alex Lee" Hello`. Inside a quoted name, use `\"` for a literal quote and `\\` for a literal backslash. Unquoted names are read literally.
- The user's **Actions** menu offers **Mute voice for me** (or **Unmute voice for me**), **Teleport**, and, when you have chat permission, **Send private message** on web and Windows. In the message field, Enter sends and Escape cancels. On touch, use the same action and the native text field.
- A delivered private message plays a distinct sound. The sender hears “Private to” and the recipient hears “Private from.” Use the ordinary chat history keys to review either line.
- In chat, commands are supported when `/` is the first character:
  - `/me <action>`: Send action text without `name:`
  - `/up`: Show server uptime (self only)
  - `/version`: Show server version (self only)
- `Shift+Z`: Users menu (available to the built-in user role and above)
- `,` / `.`: Previous/next message
- `<` / `>`: First/last message

### Items
- `H`: What are you holding?
- `I`: Locate nearest item
- `Shift+I`: List unheld items on your current elevation, nearest occupied footprint first, and teleport to the selected item with `Enter`
- `Shift+A`: Add item. Browse item types alphabetically or type the first letter of a name. If your role or ownership quota prevents creation, the shortcut announces the grid's reason.
- `O`: Edit item properties
- `Shift+O`: Inspect all item properties
- `Shift+D`: Pick up or drop item
- `Z`: Manage items on your square or in your hands.
- `Duplicate here` in item management creates a separate copy on your square, owned by you, and returns you to the grid with a status message. Anyone with item creation permission can duplicate another user's ground item, including from the item list or map. The usual creation quota and rate limit apply.
- `Hand to user`: Select an eligible nearby user to receive a held item without changing ownership.
- `Transfer ownership`: Change an item’s owner without moving it or changing who holds it.
- `Space` in item management menu: Read tooltip/help for the selected action
- `Enter`: Use item
- `Shift+Enter`: Secondary item action
- **Sign**: Press Enter to read the sign to yourself. Its owner or a user with edit-all permission can change **Text** under `O`. Walking onto the sign announces its title without reading its text.
- **Whiteboard**: Enter opens the list and reads its first row. Up and Down read one row at a time. Enter on a message offers **Replace message** and **Erase message**. Replace opens the existing text for editing. Erase asks for confirmation and defaults to No. When the board holds fewer than 20 messages, the last row is **Add message**. Shift+Enter is a shortcut to add. Escape backs out.
- For an elevator, `Enter` calls or starts opening it, enters or exits only after the door is fully open, and has no boarding effect while the door is opening or closing.
- A two-stop car selects the other stop when you board. With three or more stops, boarding opens the shared floor selector. `Up`/`Down` browse destinations and direction, `Enter` requests the selected stop, and `Escape` closes the selector while you remain aboard. An open selector updates at departure and arrival, keeping the highlighted stop when it is still available. During a trip, each listed stop is described as above or below the current destination. **Choose floor** in Commands or touch controls reopens it. `Shift+Enter` reports the car's status.
- Elevator **Stops** accepts a comma-delimited list such as `0,20,40`. **Speed** controls Z units traveled per second, defaulting to 10. Exiting at a stop without a platform lands you on the highest platform below the shaft. If there is no platform below, you remain aboard.

### Wall doors

Landing on a square beside a door plays an A6 tone and announces its compass direction, for example “Door north” or “Door west (Studio).” If the landing also announces an item, you hear the item's E6 followed by the door's A6. Multiple doors share one tone and each direction is announced. When `C` reports an adjacent door or wall, its coordinate blip sounds at A5.

The keypad beeps once per digit. The success or failure sound plays after the fourth beep and a 0.3-second pause.

- Press Enter (touch Use) beside a door to open or close it. When a door shares a square with a usable item, choose the target. C includes each adjacent door's direction and state.
- From a keypad-protected side, Enter at a locked door requests unlock. If a PIN is required, type four digits directly. The fourth digit submits automatically. Escape cancels entry. After a successful unlock the door is still closed and anyone can open it with Enter. The free side of a one-sided door can open without a PIN.
- Shift+Enter (or the secondary action under Commands) requests manual Lock or Unlock. Closing an unlocked door leaves it unlocked. Only one person can enter digits on a door at once. Cancel or ten seconds without input releases the keypad.

### World Builder

Open **World Builder** with Shift+W or through Commands. **World checkpoints** shows the grid's current choices. It refreshes when your permissions change, including while you are looking at a preview.

- **Save checkpoint** takes an optional label. Press Enter or touch Save checkpoint. The server confirms after writing the checkpoint.
- **Browse checkpoints** lists the newest first, 25 per page. Enter or Select previews a checkpoint with the changes it would make to the current world. Space reads help. Back returns to the selected row.
- **Restore this checkpoint** replaces the shared authored world for everyone. The confirmation starts on No. If the world changed after preview, review the new comparison and confirm again. A successful restore leaves a recovery checkpoint labeled **Before restore**.


- `Shift+W`: Open World Builder when the account has `world.structure.edit`.
- Choose **Walls**, **Ambiances**, or **Regions**. Each list opens on its Add option, followed by existing objects across all platforms, ordered by elevation and name. Each object's row includes its coordinates and elevation.
- In **Walls**, choose **Add wall**, select a type, then select the north, south, east, or west edge of your current square. Select an existing wall to change its type, orientation, edge anchors, position, or acoustic properties.
- `Set start edge` / `Set end edge`: Each entry shows its current `x, y, z` unit-edge anchor. Start and end are inclusive, so a one-square wall reports the same coordinate for both. `ArrowLeft` decreases that anchor's run-axis coordinate by one; `ArrowRight` increases it. The result announces only the authoritative new coordinate.
- `Slide vertically` / `Slide horizontally`: `ArrowLeft` or `ArrowRight` moves a horizontal run along y or a vertical run along x without changing its length.
- `Orientation`: `ArrowLeft`/`ArrowRight` cycles horizontal and vertical directly; `Enter` opens the shared option selector. Rotation keeps the start coordinate fixed and is rejected if the rotated run is outside the world or overlaps another wall.
- `Type`: This is the first wall action. `ArrowLeft`/`ArrowRight` cycles presets directly; `Enter` opens the shared option selector. Choosing a preset resets title, movement behavior, height, transmission, low-pass, and contact sound to that preset's defaults.
- `Edit properties`: Change sound transmission (`0..1`), occlusion low-pass (`20..20000` hertz), or the contact-sound URL.
- On transmission or low-pass, `ArrowLeft`/`ArrowRight` changes one numeric step and `PageDown`/`PageUp` changes ten steps. Inside the numeric editor, use `ArrowDown`/`ArrowUp` and the corresponding page keys.
- `Space`: Read specific help for the selected World Builder action, preset, direction, or wall. Property help uses shared metadata to report its type, options or numeric range, and editability.
- In **Walls**, select a wall and choose **Doors** to list its attached doors. Add door selects an unused unit edge by number and coordinates. A wall can have multiple doors. Sliding and rotating moves them with the wall. Remove a door before trimming away its edge.
- When a door has a PIN, its **Clear PIN** row asks for confirmation before clearing it.
- Selecting a door opens its settings. The grid includes the removal action and its confirmation with the other available settings. Door settings uses the World Builder controls. Up/Down selects a property, Left/Right adjusts an option or timeout, Enter edits a value or opens its option list, and Escape goes back. Choosing Keypad and confirming its PIN arms the lock. An open door stays open and requires the PIN on its protected side after it closes. Keypad mode adds a four-digit PIN, keypad side(s), Require PIN for (Unlock by default, Lock, or Both), and an unlock timeout of 0 to 300 seconds. A newly configured keypad defaults to 10 seconds. Zero keeps the door unlocked until manually locked. Expiry arms the lock even if the door is open; passage remains possible until it closes.
- Walls are edited live. Other connected clients receive and render changes immediately.
- In **Regions**, **Add region** creates a one-square region at your current tile. Edit its name with Enter, adjust Start X/Y and End X/Y with Left/Right, or slide its complete rectangle with Slide X/Y. Deletion uses the default-No confirmation. Regions may overlap and have no audio settings.
- `C` reads coordinates first, then every containing named region from smallest inclusive area to largest, then the platform name. For example, inside a closet within a studio on the Main floor it reads `x, y, z, Closet, Studio, Main floor`. Adjacent wall information follows the location when present. Other location readouts use the same coordinates, regions, then platform order.
- Wall deletion uses the same default-No confirmation flow as item deletion; confirmation choices do not have tooltips.
- Brick, glass, and fence walls block movement. Curtains may be crossed; wall impacts and curtain crossings play the structure's contact sound locally and spatially for nearby users.
- New curtain, glass, and fence walls use their matching contact sounds; brick uses the standard wall sound. Builders may edit any wall's sound URL.

### Audio

The number-key audio toggles act once per press; holding a key does not toggle repeatedly.

- `P`: Ping server
- `V`: Set microphone gain
- `Shift+V`: Microphone calibration
- `M`: Mute or unmute your microphone when the grid offers voice and your account can send. On a grid without voice, or with a listen-only account, joining in the browser leaves the microphone idle.
- `Shift+M`: Toggle stereo/mono output
- `Shift+1` (`!`): Toggle loopback monitor
- `1`: Toggle voice layer
- `2`: Toggle item layer (emit sounds)
- `3`: Toggle media layer (radio)
- `4`: Toggle world layer (other-user world sounds and ambiances)
- `Shift+4`: Toggle HRTF spatial audio (saved per browser; standard mode is the default)
- `Shift+E`: Effect select menu in standard or HRTF mode
- `-` / `=`: Lower/raise master volume
- `_` / `+` (`Shift+-` / `Shift+=`): Lower/raise active effect value

## Text Entry Modes (`nickname`, `chat`, `itemPropertyEdit`, `worldBuilderPropertyEdit`)

- `Enter`: Confirm
- `Escape`: Cancel
- `ArrowLeft` / `ArrowRight`: Move cursor by character
- `Ctrl+ArrowLeft` / `Ctrl+ArrowRight`: Move cursor by word (notepad-style)
- `Home` / `End`: Move to start/end
- `Backspace`: Delete previous character
- `Delete`: Delete current character
- `Ctrl+A`: Select all (replace-on-next-type)
- `Ctrl+C`: Copy current text
- `Ctrl+X`: Cut current text
- `Ctrl+V`: Paste
- `Cmd+A` / `Cmd+C` / `Cmd+X` / `Cmd+V` (macOS): same behavior as `Ctrl` shortcuts above

## Numeric Edit Fields

- `ArrowUp` / `ArrowDown`: Step value
- `PageUp` / `PageDown`: Step by 10 increments

These controls also apply to Windows numeric forms, including microphone gain.
Stepping places the caret at the end; subsequent typing appends. Left/Right keep
ordinary caret movement, and Escape cancels the draft.

## Menu/List Navigation Modes

Applies to effect select, user/item list modes, item selection, item property list, and the shared option selector.

- `ArrowUp` / `ArrowDown`: Move selection
- `PageUp` / `PageDown` in item property list: Jump 10 values for left/right-editable option fields
- `PageUp` / `PageDown` in the option selector: Jump 10 options backward/forward
- `ArrowLeft` / `ArrowRight` in user list: Lower/raise selected user listen volume (`0.5..4.0`)
- `Enter`: Confirm selection
- `Escape`: Exit/cancel
- `Space`: Read tooltip/help for current option (where metadata is available)
- First-letter navigation: jump to next matching entry

## Command Palette

Opening the normal grid command list requests current rows from the server. The grid supplies their ordering, labels, shortcuts and Space help using current permissions and world targets. Clients report their supported commands and local help/history availability. Escape can dismiss a pending menu, and a late response cannot reopen it. Actions continue to recheck their world rules when selected.
The Windows command list stays open while its current server result is pending, including when other grid packets refresh the view before that result arrives.

- Available in `normal` mode and `pianoUse` mode
- With the grid focused, `Shift+K`, `Applications`, or `Shift+F10` opens the ChatGrid palette without showing the browser's context menu.
- Shows only commands available in the current mode/context
- `ArrowUp` / `ArrowDown`: Move selection
- `Enter`: Run selected command
- `Escape`: Close palette and return to prior mode
- `Space`: Read tooltip/help for selected command
- First-letter navigation: jump to next matching command

## Yes/No Confirmation Menu

- `ArrowUp` / `ArrowDown`: Move between `No` and `Yes`
- `Enter`: Confirm current choice (default selection is `No`)
- `Escape`: Cancel

## Users Menu

- `Shift+Z`: Open users
- `Space` on root actions: Read tooltip/help for the selected action
- Menu options are permission-gated and include:
  - list registered users with role, account status, and online/last-seen presence (`user.list`; built-in user, editor, and admin roles)
  - role management
  - change user role
  - ban user
  - unban user
  - delete account
- In admin role management:
  - role list includes role user-counts
  - `Enter` on role opens permission toggles
  - `Enter` on `Add role` opens role name editor
  - every role shows **Delete role**. Selecting it on a protected role reads the grid's reason. For a deletable role, choose a replacement for its members.

## Piano Use Mode

- `1-9` (and `0` for the 10th slot): Switch instrument preset quickly
- `A S D F G H J K L ; '`: Play white keys (C major from C4 upward)
- `W E T Y U O P ]`: Play sharps
- Multiple keys can be held/played at once
- Shifted note keys are ignored
- `?`: Open piano-mode help viewer
- `-` / `=`: Shift octave down/up
- `Z`: Start, pause, or resume recording on this piano (max 30s recorded time)
- `X`: Play back saved recording on this piano (stops demo first)
- `Enter`: Play demo melody (press again to restart; stops recording playback first)
- `C`: Stop demo, recording playback, and active recording
- `Escape`: Exit piano mode

Piano keyboard and command bindings are shared by browser and Windows clients.
Shift+K, Applications, Shift+F10 or right-click opens the piano command list.
The grid supplies the available actions, their labels and help. Opening the list refreshes recording ownership, saved recording and edit permissions. Keyboard shortcuts use the same accepted actions. Live note presses and releases remain responsive while the grid processes commands.

Windows property editors open after the grid confirms the edit action and render the server's projected fields. A live permission change refreshes that action from the grid and closes an editor that has lost access. Rejected writes retain their draft and announce the server's reason. If someone changes the item while you are editing text, review the current value alongside your draft before submitting again. Numeric piano previews operate within the active piano or selected editor.
Enter requests the server's demo; X requests the saved recording. Neither starts
while recording or paused. Z starts, pauses or resumes recording; C stops playback
and recording. Session commands act once per held key, while Minus and Equals can
repeat octave steps. Escape exits piano mode and stops a demo started by that user.
Focus loss releases held notes while retaining the active piano mode.

## Help Viewer Mode

- `ArrowUp` / `ArrowDown`: Previous/next help line
- `Home` / `End`: First/last help line
- `Escape`: Exit help viewer
- No first-letter navigation in this mode

### Platforms (World Builder)

- Choose **Platforms** to browse every elevation or **Add platform** to enter a new flat rectangle. Creating a platform opens an unsaved draft at your position. Set its Name, Start X/Y, End X/Y and Elevation, then choose **Create platform**. This permits coordinate entry for disconnected islands and new elevations.
- Use the shared property controls. `Up`/`Down` browse rows, `Left`/`Right` adjust coordinates by one, and page keys adjust by ten. `Enter` opens text entry, where `Up`/`Down` step the value. `Space` reads the selected property's tooltip and range. Signed integer coordinates range from -1,000,000 to 1,000,000.
- Existing platform edits are validated and saved by the server. Only the accepted property value is announced. Reversed corners are normalized. Platforms may touch, and platforms at different elevations may share X/Y coordinates. Same-height overlaps are rejected. Disconnected platforms are allowed.
- **Footsteps** selects the platform's walking sounds, starting with **Default**. Use Left/Right to change the sound set or Enter to open the shared options list. Space reads help. After the server accepts a change, only the selected sound set's name is announced.
- **Teleportable** is on by default. Turn it off to prevent arrivals by teleporter or by selecting a player or item from a list. Players can still walk onto the platform, arrive by elevator, and teleport away.
- **Delete platform** uses the shared confirmation controls. Deleting or shrinking a platform moves anyone whose square loses support to `0, 0, 0` if it is supported, or to the lowest X/Y corner of the first remaining platform. People on retained squares stay in place. Placed items and required landings can block the change, and at least one platform must remain. A rejected edit announces the server's reason. `Escape` returns to the previous menu or cancels text entry.

### Travelators (World Builder)

- In World Builder, choose **Travelators**, then **Add travelator** or an existing belt. **Direction** selects North, East, South or West. Use Left/Right to cycle or Enter to choose. Choosing the opposite direction swaps the entrance and exit on the same squares. A quarter turn keeps the entrance and length fixed.
- **Set start edge** adjusts the entrance and **Set end edge** adjusts the exit. East/west belts adjust along X and slide along Y. North/south belts adjust along Y and slide along X. **Slide vertically** or **Slide horizontally** moves both edges together. Space reads help for the selected row.
- **Elevation** sets the height for the whole belt. Every belt square needs platform support at that elevation, and a belt needs at least two squares. Choose **Create travelator** to save a draft. Edits to existing belts save as the server accepts them. **Delete travelator** asks for confirmation.
- **Speed (seconds per square)** defaults to 0.10. Left/Right adjusts by 0.01, or press Enter to type a value from 0.05 to 1.00. Smaller values move riders faster. Changing the setting also affects anyone already riding.
- During play, the entrance has its own step sound. Walk one square toward the exit to board. Landing farther along the belt starts the ride immediately. Use the normal movement keys to step off or walk against the belt. Doors, keypads and teleporters still work while riding.
- Nearby players hear the boarding sound and the slide following the rider. Walking on the belt plays the platform's usual footsteps. Standing still while the belt carries you produces only the slide.

### Ambiance editor (World Builder)

- In **Ambiances**, choose **Add ambiance** to create one at your current square or select an existing ambiance at any elevation. Both open the same editor, with Type first.
- `Up` / `Down`: Browse Type, Name, start/end X and Y, horizontal/vertical slide, Volume, Fade distance, and Delete.
- `Left` / `Right`: Adjust the selected edge, slide, type, or numeric property. `Enter` opens a type selector or name/numeric entry; `Space` reads its tooltip and controls.
- `Escape`: Cancel text/selection or return to the previous menu. Deletion uses the shared confirmation dialog.
- World audio layer (`4`): Includes ambiance loops. `Shift+4` changes HRTF as usual.
- Value adjustments play one confirmation when accepted by the server. Pressing past an existing numeric limit plays only the boundary sound.

### Item actions

Right-click an item on the map to open its actions. In the item list (Shift+I), press Applications or Shift+F10, or use Commands on touch. The menu shows the actions you have permission to use on the selected item. **Edit item**, **Transfer ownership**, and **Duplicate here** work from any square when the item is on the ground or you are holding it. Select a recipient and confirm to transfer ownership. **Duplicate here** creates an independent copy you own on your current square. Choose **Pick up item** while standing on a carryable item and **Drop item** while holding it. To **Delete item**, stand on the item or hold it, then confirm.

Once editable properties are open, you can continue changing that item if the player moves off it. Closing the editor ends that access. Permissions and ownership are checked for every edit.

## Windows client

In Windows, **Grid → Settings** or `Ctrl+,` opens Settings. `Alt+1` focuses the grid or current menu. On the grid, press an arrow or WASD to walk immediately and hold it to continue at the grid's movement interval. Hold two directions to walk diagonally. Press `C` for coordinates. Chat and History are outside the ordinary Tab order. Press `/` for a public message, apostrophe for a private message or `N` to edit your nickname. Each opens a standard text dialog with the grid's field label and character limit. Escape returns to the grid. Use comma or period to review messages.

**Grid → Grid commands** opens the same available actions as the grid's context menu. In piano mode it opens piano commands. The Windows menu bar uses the same command sections, labels and permissions. The Audio menu shows the current HRTF, mono and playback-layer settings as checkmarks. Choose floor appears in the contextual palette while riding.

`Shift+L`, `Shift+I` and `Shift+A` open the shared native list for users, items and item types. The Applications key, Shift+F10 or right-click opens actions from a selected user or item. Item editors use the server's property labels, visibility rules, value ranges, options and Space help. Left/Right adjusts a value, Enter opens text/number entry or an option list, and Escape backs out. Successful adjustments announce the value alone.

In the Windows grid, Enter includes adjacent doors alongside usable items. Shift+Enter requests the door's lock/unlock action. PIN entry stays on the grid and plays one beep per digit, then waits 0.3 seconds after the fourth beep before the result tone. Escape cancels entry. The server owns keypad exclusivity, inactivity expiry and unlock deadlines.

Moving sidewalks use the server's belt clock in web and Windows clients. The entrance waits for one walking step onto the path; other belt squares board automatically, including teleport arrivals. Arrows/WASD remain normal walking controls, so walking against the belt is possible and a sideways step leaves it. A wall or closed door keeps the belt running underneath the rider until passage opens.

Door property labels, options, limits and Space help come from the shared server builder catalog. The private four-digit PIN entry and confirmation interaction remains separate from ordinary text properties; existing PINs are never displayed.

In Windows, nearby elevator entry and exit notices share chat history, so the chat review keys can repeat them without adding another history line.
In the native grid, `Shift+K`, `Applications`, `Shift+F10` or right-clicking the focused grid control opens the grid command palette outside piano mode. It uses the shared command labels, shortcuts and Space help, and shows actions available in the current context. Selecting a command runs the same action as its keyboard shortcut. Escape returns focus to the grid. User and item list context menus and the piano command list keep their own actions.

On the Windows floor map, right-click any occupied square to open the item's actions.
If items overlap there, select one first. Editing follows the item's permissions.
Pick up appears when your character stands on a square the item occupies.

In Windows, U includes your own nickname and announces the connected-user count. Shift+Escape has no disconnect action. The World Builder and Users menus follow your current grid permissions.

Windows C reads nearby wall titles and door direction/open/lock state after your current location. Its higher blip indicates an adjacent structure. Command feedback uses interface audio independently of voice, item, media and world layers; master-volume feedback uses the newly selected volume.

Windows user-list rows include current listen volume, distance/direction (or different floor), named regions/platform and carried items. Item-list rows include the item type and nearest occupied-square location; both lists retain stable entity selection through updates.

Ordinary item interactions are described by the server and use the same list,
text-entry and default-No confirmation controls in web and Windows. Up/Down
browse, Enter chooses, Space reads the selected row's help, and Escape returns
to the server-provided parent or the grid. The server supplies shortcut commands,
text labels and character limits. On a whiteboard, Enter lists messages,
Shift+Enter writes when there is room, and selecting a message offers Replace
message and Erase message. Rejected edits keep their typed text.

Platform and named-region property rows use the grid's current editor projection
for row order, labels, help, values, choices and numeric limits. Arrow and Page
adjustments read the accepted server value once. Region Page adjustments submit
one canonical field change. If another builder changes the object while a text
edit or delete confirmation is open, the server rejects the stale operation and
refreshes its controls. Review the refreshed value before trying again.

In platform and region property lists, Enter opens a typed coordinate using the
row's server-provided numeric bounds. Escape returns to the selected row.

Add platform requests its initial position, defaults and property rows from the
grid. Enter on a boolean toggles its value. Enter on a choice opens the shared
option list, and text and numeric fields use their declared entry controls.
Arrow and Page adjustments announce the value once.
Add door uses the available positions published by the grid. Creation checks
the wall revision shown when placement began.
Door keypad entry uses the grid's PIN length and prompts, with one beep per
digit and the existing pause before the result sound. Inactivity ends when the
grid reports that the private entry session expired. Builder PIN entry uses the
same policy and asks for confirmation. Shift+Enter offers lock or unlock only
for nearby doors where the grid currently makes that action available.
