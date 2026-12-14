# Item Types

## Signs and whiteboards

Add the **Sign** preset for text that visitors can read with Enter. A sign is a widget whose text is a **text** variable shown in its properties, right after its description. A new sign is blank and reads "This sign is blank." Its owner, or someone with permission to edit any item, can set up to 4,000 characters there. Its rules read the text only to the reader. Signs saved as the old sign type load as this preset, keeping their title, description, text and rules.

Add a **Whiteboard** for up to 20 shared messages of 255 characters each. Messages appear in insertion order. Enter opens the list and reads one row. Anyone permitted to use the board can add, replace, or erase a message, including one written by another user. Replacing a message keeps its position. The **Add message** row appears whenever a slot is available, including on an empty board. The board must still be accessible when a change is submitted. The item title uses normal ownership permissions.

Sign text and board messages are saved with the item. Duplicates have independent contents. Adding or replacing a message plays a short writing sound at the whiteboard. Reading or erasing a message is silent to other players.

## Widget switching

A plain widget starts with no rules, so using it does nothing until you give it some. The **Switch** preset is a widget with a **Switch** rule: when used, it flips **Enabled** and tells the user and others nearby that it turned on or off. A widget's emitted sound plays while it is on and stops when it is off. Its **Use sound** is separate: a one-shot that plays on every use, whichever way it switches. Edit the Switch rule to change its wording or add conditions, or delete it so using the widget no longer switches it. To play different sounds for on and off, give each state its own rule with a **Setting** condition and **Play sound**. Widgets have no use text of their own; rules say everything a widget reports.

## Widget dimensions

Walking onto a widget announces it and plays the item ping once. Walking between its occupied squares stays quiet for that widget. Leaving and stepping back onto it announces it again.

Widgets start at 1 by 1 by 1. In the item property editor, Width counts squares along X, Depth along Y, and Height along Z. Each count includes the starting square. For example, setting Width to 3 on a widget at X = 10 makes it occupy X = 10, 11, and 12. The starting square stays in place as you resize. Use Left or Right for one-square adjustments, Enter to type a size, and Space for help. Each dimension accepts whole numbers from 1 to 1000, within the world coordinate limits of -1000000 through 1000000. A widget's whole base must have platform coverage. Its height can reach through air and intersect another platform. Use the widget from any occupied cell. Dimensions add no walking surface or movement obstruction.

Pickup, carrying, handing and drop translate the widget's bounds together. A drop uses the carrier's current server position and rejects unsupported footprints. A carried widget stays held through disconnect and restart, footprint and all. Duplicate preserves dimensions and places the new anchor at the caller. Sound is positioned at the nearest point of a broad widget to the listener. All other current item types retain their existing fixed footprints.

## Duplicating items

Duplicate here is available to users with item creation permission for every ground item or item they hold. Ground items can be duplicated remotely from the item list or map. The new item appears on the caller's square, belongs to the caller and copies the source's current saved authoring properties. It has its own identity, initial revision, timestamps and independent saved piano recording. Carrying, active playback and elevator travel state start fresh. Editing or deleting either item leaves the other intact. The normal ownership cap, footprint validation and creation rate limit apply.

**Duplicate linked here** places a copy that shares its title, description, sounds, footprint, rules and variable declarations with the source. It is offered to the definition's owner and item administrators under the usual creation, duplication and rule permission checks. The new item has its own owner, stock, resources, variable values and runtime state. Several sources can share a definition while their stock and the origin of their issued copies remain separate.

**Issued copy mode** in the source's properties sets how **Create item** and **Exchange** issue new copies. **Default** links stackable rewards and issues other items independently. **Linked** shares the source's authored definition even for nonstackable rewards. Existing items can be linked when a source next issues a reward or a builder chooses **Linked**. Older independent copies keep their own authored settings.

**Edit shared definition**, **Shared rules** and **Shared variables** change the authored properties on every linked item. The grid checks the definition owner's permission as well as item editing permissions. Choose **Independent** in a linked item's properties to detach it for individual editing. Locks still apply. Copies keep their shared definition when the original source is deleted.

## Stacks

A pickup sound plays from the receiving player's position when an operation adds items to their inventory. The player and nearby listeners hear it through the same acoustics as footsteps. It applies to pickups, handoffs, rewards, exchanges, and moves into inventory, including stack merges. A batch that fills inventory and places the remaining items on the ground still plays once.

Carryable items have a **Stackable** setting, off by default. Pianos don't, because each one owns its own recording, which units of a stack couldn't share. A stackable item holds a quantity of identical units, such as tickets, and counts as one carrying slot and one owned item however many units it holds. Lists, held-item readouts, chat and the delete confirmation name a stack of several as its title and quantity, such as "Ticket, 5", and Inspect has a **Quantity** row.

Stacks merge when their authored properties or shared definition, owner, source, protection, footprint and instance state are compatible. Editing the shared description leaves tickets from the same source compatible with later rewards. Picking up a stack joins one you already hold. So does being handed one, or receiving one from **Create item**, which issues a stackable source as a single stack. A merge needs no free carrying slot, so a player with full hands can still pick up more of what they hold. A stack holds at most 9,007,199,254,740,991, the largest whole number stored exactly; units that would pass that join another compatible stack with room or take a free slot instead, and are refused when neither is available.

**Drop** and **Hand to user** on a stack of several ask how many, with the whole stack filled in. Single items don't ask. Dropping or handing part of a stack splits it: the units handed or dropped become a fresh item with the same owner, source and protection, and the split counts toward the owner's item limit. Handed units join a stack the recipient holds when it has room; otherwise they need a free slot. Each split and merge is planned whole and committed in one step, so a refusal leaves both stacks and both carriers as they were. **Hand to user** lists anyone who can take at least one unit, and the handler checks the chosen count. Quantities are kept through ownership transfer, disconnects and restarts. Stacking can be turned off only once a stack is down to one, and rules can't change it. Duplicate copies the setting but starts the copy at one.

## Protected items

Carryable items, such as keys and tickets, have four locks in their properties: **Lock editing** (properties, rules and tags), **Lock duplicating**, **Lock handing and dropping** and **Lock ownership transfer**. All are off by default, which keeps today's behavior.

The owner who turns on the first lock becomes the item's protection authority, its issuer. The issuer and administrators (anyone allowed to edit any item) manage the locks and aren't restricted by them. The issuer keeps editing rights to the item after giving its ownership away. Everyone else, owner included, is refused a locked operation, and its action isn't offered. The owner can still pick the item up, use it and delete it: Delete disposes of that one copy and leaves its source and other copies alone. A locked item stays with its holder on logout. Recovery can move it without changing its locks. As with any item, nobody else can edit it while someone carries it.

A duplicate keeps its source's locks and authority. Inspect's **Protection** row lists the locks in force and who manages them. Rules can't change protection.

## Who hears a use

Items report their uses through rules: a **Say** action's **Who** and **Where** choose its readers. **Nearby** reaches players within the item's sound range, measured to the nearest square of a broad item or from the carrier of a held item. These are the players who hear its use sound. **Region** reaches players who share a named region with the item; outside every region it reaches nearby players. **Grid** reaches everyone.

Use and secondary-use messages from other item types, such as the piano and a radio's now-playing report, reach nearby players.

This is behavior-focused documentation for item types and their defaults.

## Descriptions and tags

Every item type has a **Description** of up to 1,000 characters and up to 8 **Tags**. Tags are short labels of lowercase letters, digits and hyphens, separated by commas, such as `key-red, ticket`. The grid lowercases tags and removes repeats. Rules can check whether a player is holding an item with a given tag. The description is shown exactly as written; placeholders such as `{var:name}` are not filled in, because descriptions go to every player and rule variables stay on the grid. A rule's text can include the description with `{description}`.

## Rules

Rules let an item respond in new ways without a new item type. A rule reads "when this happens, if these conditions hold, do these actions". Choose **Rules** from an item's actions to edit them. Rules need the **Edit item rules** permission (`item.rules`, given to admins and editors) and permission to edit the item.

- **Triggers:** **Used** runs after the item's own use, with `{result}` set to its outcome. **Secondary use** runs after a secondary use. An item with no use of its own, like a plain widget, can be used only while it has an enabled **Used** rule with actions; otherwise the grid answers "You cannot use this item." and plays no use sound. Likewise an enabled **Secondary use** rule gives any item a secondary action; without one or a native secondary action the grid answers "No secondary action available." **Stepped on** runs when someone walks onto the item from a square outside it, and **Stepped off** when they walk off it. **From** and **Toward** choose a compass side, or any. A diagonal step counts for both of its sides. A turnstile that greets people only at its entrance uses **Stepped on** from that side. Every committed move counts: walking, climbing, changing floors, riding a travelator, a cabin or teleporting. Walking and travelators have a direction. A teleport or cabin ride has only where it started and ended, so it fires a step trigger set to any side but never one set to a particular side. An item being carried never triggers, and placing, moving or editing an item never fires a step trigger by itself. **Picked up** runs when someone picks the item up from the ground, **Dropped** when they drop it, and **Handed** when they hand it to someone else; `{actor}` is the person acting and Handed also fills `{recipient}` with the receiver's name. Handing fires only Handed. Refused requests, picking up an item already held, carried movement, logout, login and administrative or automatic recovery fire none of them. **Named action** offers its **Label**, such as Pet or Knock, with its optional **Tooltip**, in the item's actions (`U`, the item context menu and the `Shift+I` list's context menu) to anyone who may use items and is on the item's square or holds it. It runs only when chosen and is identified by its rule, so renaming keeps it working; the grid rechecks distance, permission and that the rule is still enabled when the choice arrives. Only enabled rules with a label and an action are offered. **World issues** lists a named action with no label and two on one item with the same label. **Heard** runs when someone says something in ordinary public chat where the item hears it: **Where** is **on the square** (the item's squares, or its carrier's square while held), **nearby** (the item's Sound range, with the same placement and height as its sound, whether or not it plays one) or **grid** (anywhere). **Match** is any message, or equals, contains, starts with or ends with **Text**, ignoring capitals unless **Case sensitive** is on; a text match with no text never runs and is listed in **World issues**. `{message}` is what was said. Each matching rule fires once per line, however many people heard it. Private messages, system messages, slash commands including `/me`, refused chat and rules' own Say lines never trigger it. Enabled controls only an item's sound, not its rules. **Comes within range** runs when someone moves from farther away to within **Squares** of the item, 1 to 30, measured straight across to the item's nearest occupied point, so someone directly above or below on another floor counts. **Leaves range** runs when they move back beyond it. Each runs once per crossing, so moving around inside the range stays quiet.
- **Conditions** are checked in order; the first that fails stops the rule. Each can be turned around with **Not**.
  - **Chance**: continue some percent of the time.
  - **Holding**: the player holds a number of matching items. **Match** is any item, an item with a tag, one chosen item, or **source**: copies a **Create item** rule issued from the chosen **Source** item, which picks out genuine issued objects where a tag or title could be copied. **Item** and **Source** list what you hold, then the item list nearest first, and read the chosen item by its title. **Count** is **at least**, **exactly** or **at most** the **Number**, at least 1 by default, which is how older rules load. Each unit of a stack counts, summed across every matching item held. **Not** still reverses it.
  - **Setting**: one of the item's on/off settings, such as a widget's **Enabled**, is on, or off.
  - **Compare** (stored as `variable`): **Compare** and **To** are two equal operands. Each is text, a number, or placeholders such as `{var:score}`, `{result}`, `{message}` or `{actor}`, with the same variable inserts on both, filled in before comparing. **Comparison** is equals, less, greater, contains, starts with or ends with. **Compare as** is **Automatic** (the default), **Text** or **Number**. Automatic uses the type of a variable written alone on either side, such as `{var:score}`: numbers compare as numbers, on/off by on or off, and text and lists as text. With no such variable, less and greater compare numbers and the rest compare text. Number compares 001 and 1 as equal; Text compares them as written, and a value that isn't a number never matches less or greater. **Case sensitive** applies to text and is on by default. A reference to a variable that isn't declared never matches, whether it is the whole side or inside longer text, and is listed in **World issues**. For Rock Paper Scissors, compare `{var:player}` equals `{result}`. Compares saved with the older Variable or Value modes load as `{var:name}` compared automatically, or with their subject and Text or Number choice.
  - **Once per person**: once per visit (until logout), once every so many minutes, or ever. A turn is used only when the rule's actions run. On an action, it keeps its own memory for that action, apart from the rule's and other actions'; changing the rule's actions starts that memory over, as for Pick.
  - **Is owner**: the player owns the item.
- **Actions** run in order. Each action can have up to 5 conditions of its own (**Add condition** on the action), checked just before it runs; if any fails, only that action is skipped and the rest go on. They are checked when reached, so they can read `{result}` from earlier actions. A Once per person condition on an action counts only when that action runs. Use Compare with `{result}` to test what an earlier action produced. Check lists an action's conditions without testing them.
  - **Say**: send text. **Who** chooses the readers: **actor** is only the player who caused the rule, **others** is everyone in range except that player and **everyone**, the default, includes them. **Where** sets the range for others and everyone: **nearby** players within the item's sound range (its emit range), the **region** the item is in (nearby players outside every region) or the whole **grid**. Where is not offered for actor. Each reader gets the line once. Text can include `{actor}`, `{item}`, `{result}`, `{description}` (the item's description) and `{var:name}`.
  - **Play sound**: play a sound library recording or playlist from the item. **Volume** is a percent of the sound's library volume, 100 by default. The **Sound** picker selects a library source, and the field can also use `{result}` or `{var:name}`. A typed unique display name is saved as its stable library reference. **Choose** can offer current eligible library sources; its answer can be saved to a text or list variable and played later. At runtime the grid resolves the rendered value against current library entries, accepting stable references and unique case-insensitive display names, then checks current eligibility. Missing or ambiguous names, removed sounds, empty playlists, streams and arbitrary URLs are refused with actionable rule-trace feedback.
  - **Set variable**: set a variable, or add to a number. The value can include placeholders. **Next** and **Previous** move a list variable to its next or previous choice, wrapping at either end, and need no value.
  - **Switch setting**: turn one of the item's own on/off settings on or off, or flip it, such as a radio or widget's **Enabled**. The change goes through the same checks as an edit in the item's properties, and players see it right away. Later actions read the new state, `on` or `off`, as `{result}`.
  - **Wait**: pause 0.1 to 30 seconds before the next action. If the item or the rule changes or is deleted meanwhile, the rest of the rule doesn't run.
  - **Pick**: pick one of a comma-separated list of choices. **Mode** is **random** (the default), **sequential** (the next choice, starting over after the last) or **shuffle** (each choice once in a random order, then a new round). Sequential and shuffle keep one place per item, rule and action, shared by everyone; changed choices, saving any change to that rule's actions (including reordering, removing or switching the mode of a Pick) or a reset start over. Variable edits and saving other rules keep it. Later actions read the choice as `{result}`.
  - **Random number**: pick **Count** whole numbers, 1 to 100 of them, each from **Minimum** to **Maximum** inclusive, both within -1,000,000 to 1,000,000. Zero and negative numbers work in either bound, including variables. A new action picks one number from 1 to 100. Each field is a number that Left/Right and Page Up/Down step like other numbers, and Enter lets you type a number or insert a variable such as `{var:number}`. A field holding a variable isn't stepped; press Enter to change it. A minimum above the maximum skips the action. Later actions read the numbers as `{result}`, such as `-3, 5 (total 2)` for two. For a random coordinate, pick one number from -10 to -1, then **Teleport** to `{result}, 5, 0`; the destination must have a platform. The Dice preset uses it with a minimum of 1 and its own count and sides.
  - **Consume item**: take **Quantity** matching units from what the person holds, matched like **Holding**, such as 5 tickets, an earned key or a snack. It works from any trigger with a person, such as a toll when someone steps on a square or a swear jar that hears a word. Holding, Choose and Say can check the count, announce a price or ask for confirmation first, but Consume item checks what is available on its own. The rule's author must be allowed to take each item: administrators may take anything; otherwise the author must be a protected item's authority (see Protected items), or own an unprotected item or the source it was issued from, so a player's own look-alike can't pay. Every unit is counted before anything changes. Smaller stacks are used first, part of a stack reduces its quantity, and an emptied item is removed as if deleted. If too few units qualify, nothing is taken, the person is told how many they have, and the rest of the rule does not run. When nobody caused the rule, Consume item, Create item, Teleport, Choose and Ask stop it, since what follows depends on them; other actions that need a person are skipped. Use it on its own when taking is the point; for a purchase that should deliver something, use Exchange.
  - **Exchange**: a purchase in one step, such as 15 tickets for a soda. **Match**, **Tag**, **Item** and **Source** choose what is paid, as in **Holding**, and **Price** how many units, counting each unit of a stack. **Product**, **Quantity** and **Destination** choose what is given, as in **Create item**, including large stacks of a stackable product. Payment is taken by Consume item's rules and the product is issued by Create item's, from any trigger with a person. Both sides are checked together before anything changes, against the inventory as the payment leaves it: a stack the payment empties frees its carrying slot and its place in the ownership limit for the product. If either side can't be done, such as too few units, a missing or protected product, a lost permission or nowhere to put it, nothing is taken or given, the person is told why, and the rest of the rule doesn't run. On success they hear what they paid and received. Say, Choose and conditions can announce the price or ask first, but aren't required. An Exchange whose product no longer exists is listed in **World issues**.
  - **Create item**: give the person new copies of a **Source** item anywhere in the world, chosen from what you hold and the item list. A source someone else is carrying works too. **Destination** is **inventory**, the default, which fills the person's free carrying slots and sets the rest, and anything that can't be carried, down at their feet; **actor square**; or **item square**, the square of the item running the rule. **Quantity** is how many to give each time, up to 1,000,000,000. A stackable source gives them as one stack, such as 100 tickets in one item, joining a stack the person holds when it has room. Any other source gives separate copies, at most 20 at a time; a larger Quantity is refused when the rule runs, so turning a source's stacking off later refuses the reward rather than shrinking it. The person owns each copy, which starts with fresh runtime state and records the genuine source. The source's **Issued copy mode** determines whether the copy shares authored properties with the source. Protection is carried over from the source. Its rules keep their authors, so an issued dispenser can issue items too. The rule's author must be allowed to create items and own the source, unless they administer items, and the source's Lock duplicating must not refuse them. Every copy is checked before any is made: the person's ownership limit, their carrying slots, and room for the rest on the chosen square, which can't be an incline. If any check fails, or a copy's own resources can't be saved, such as a piano's recording, nothing is created and no copied resources are kept; the person is told why, and the rest of the rule does not run. On success they hear how many they received and how many were set down. A Create item whose source no longer exists is listed in **World issues**; copies already made are unaffected. Issuing isn't a pickup or a hand, so it fires neither.
  - **Teleport**: send the person to a **Destination** written `x, y, z`, which can use variables such as `{var:destination}`. **Style** is **travel**, the default, which moves the sound past the person at list teleport speed (up to three seconds), or **fade**, a two-second transition. Teleporters saved before Travel became the default keep Fade. It uses the same landing checks as teleporting from a list: the platform must allow teleporting, and a person riding an elevator must leave it first. Walls along the way don't matter. Later actions read the destination as `{result}`. If the person cannot land there, they are told why and the rest of the rule does not run. A destination with no platform under it, or variables that don't read as `x, y, z`, is listed in **World issues**; placeholders known only when the rule runs, such as `{result}`, are checked then.
  - **Choose**: ask the person who caused the rule to pick an answer. **Choices from** defaults to written answers in **Choices**, a comma-separated list (quote an answer with a comma), with `yes, no` by default. **Question** and the written choices fill placeholders, and **Starts on** names the written answer the list starts on. Choose can also offer held items, items on the person's square, nearby items, contents of the rule item, online people or nearby people. Item lists can filter by **Match**. **Range** sets the maximum straight-line distance for a nearby list, including differences in elevation. The rule stops if nothing is eligible and announces when only the first 100 choices are shown. Later actions read the offered label as `{result}`. The rule also retains the identity of the chosen item or connection for the current firing.
    - **Holding**, **Consume item** and **Exchange** can set **Match** to **selected**, which counts or takes units of the exact selected item from the actor's hands. **Create item** can use the selected item as its source, and **Exchange** can use it as the product. The usual author permissions, protection, stock and capacity checks apply. **Create item** can also set **Recipient** to **selected** to deliver to the chosen user. Inventory overflow and the player-square destination use that recipient's position. **Exchange** charges and delivers to the actor. When an action needs a selection that is missing or no longer eligible, it stops without modifying inventory.
  - **Move item**: relocate an existing item. Set **Source from** to **fixed** and choose an item, or use the item picked by **Choose**. **Destination** can be the actor's inventory, the selected user's inventory, the actor's square, the rule item's square or a container. Choose a fixed container or use the selected item as the container. **Quantity** of zero moves the whole object, including any contents. Whole or partial stack moves into inventory join a compatible held stack when it has room, even when every carrying slot is occupied. Joining retains the receiving stack's identity and configured stock, following ordinary pickup and hand behavior. Without a compatible receiving stack, a whole move keeps its identity, owner, settings and stock. To move part of a stack, set the number of units; a new stack leaves issuance stock on the original item.
    - The rule author needs current edit access to the item and its enclosing containers, and to the destination container when one is used. Items held by another player are unavailable as sources. Held items follow hand and drop permissions and locks. The grid also checks carrying capacity, ground footprint and containment cycles. If the move can't finish, it leaves the item where it was and stops the rule. **World issues** lists missing fixed sources and target containers.
    - A move from the ground to a player's hands fires **Picked up** for the recipient. A move from hands to the ground fires **Dropped** for the holder, and a move from one player's hands to another's fires **Handed** with the recipient. Moves involving a container don't fire these triggers.
  - **Ask**: ask the person to type an answer. **Answer** is **text**, between **Shortest** and **Longest** characters (0 to 500; Longest defaults to 500), or **number**, any finite number from -1,000,000,000 to 1,000,000,000, decimals and negatives included. **Minimum**, **Maximum** and **Step** are optional numbers: empty means none, Left/Right step them from 0, and Enter takes a number or a variable such as `{var:top}`. With a Step, only multiples of it counted from the minimum, or from 0, are accepted. Limits outside that range, a Step below 0.000001, a Minimum above the Maximum, or a Step with no multiple in range stop the rule with that reason. Later actions read the answer as `{result}`.
  - Choose and Ask open an ordinary item view for that person, who needs to be able to use the item there, and wait without holding up the world. A person has one open question at a time; another question for them while one is open is skipped and stops its rule. Escape, walking away, opening another item, the item going away, the rule being removed, turned off or changed, disconnecting, a restore or five minutes without an answer close the question and stop the rule; the rule, its author's permission and the person are checked again when the answer arrives, so later actions never run with a made-up answer. Each person's answer belongs to their own firing; variables stay shared. Check doesn't ask.
  - **End rule**: skip the rest of this rule's actions. What already ran stays done, and other rules are unaffected. With conditions of its own it ends the rule only sometimes, for early exits or either-or outcomes.
  - **Go to**: run the action with the chosen **Label** next, earlier or later in the same rule. Any action can have a **Label**, unique in its rule; it stays with its action when actions move, and renaming it updates the Go to actions that use it. A duplicated action leaves its label behind, so Go to actions keep pointing at the original; a duplicated Go to keeps its target. The rule list reads a labelled action as `label: action`. With conditions of its own, Go to branches or repeats only while they hold; when one fails it is skipped and the next action runs. A Go to whose label no longer exists stops the rule there and is listed in **World issues**. Values such as `{result}`, variables and End rule work as usual inside a loop. A rule runs at most 500 actions in a row without an answer and then stops, so a loop with no way out, even one with Waits, ends; each accepted Choose or Ask answer starts a new 500, so a game such as Hi-Lo can go on for as many rounds as the player answers. **Check** lists each action once and says where a Go to would jump, without running a loop. A firing's trace keeps its latest 50 steps, after a line saying how many earlier steps were left out, so a long game's trace stays short.
- **Variables** are typed: number, text, on/off, or a list of choices. Each has a starting value. Names, and placeholders such as `{result}` and `{var:score}`, match whatever their capitals: `{Result}`, `{VAR:Score}` and a Set variable naming `SCORE` all mean the same thing, while the values themselves keep their capitals. Two variables can't differ only by capitals; a world saved with such a pair keeps both, matches each exactly where written that way, and lists the pair in **World issues** until one is renamed. Rules change the current value, which is saved with the world but does not change the item's revision, so a rule firing never makes an open editor stale. **Reset values and memory** returns every variable to its starting value and forgets who has used once-per-person rules. Turn on **Show in properties** to list a variable with the item's own settings, right after **Description**, read by its name. Anyone who may edit the item can change it there like any other setting, which sets both its value and its starting value. When a rule or a reset changes a shown variable, everyone gets the new value right away, even mid-firing before a **Wait**. **Pick random** can read its choices from a variable, such as `{var:spaces}`.
- **Limits:** 50 rules per item, 20 conditions and 500 actions per rule, 16 variables. Each rule has an optional cooldown, which starts when the rule's conditions pass. An item runs at most 10 rules in 10 seconds; only rules whose conditions passed count. Separately, an item checks at most 100 rules in 10 seconds, whether or not they pass. If a rule is edited, switched off or deleted while it is running, its remaining actions are skipped.
- **Who a rule runs as:** saving a rule makes you its author. A rule whose author no longer has `item.rules` is skipped. Duplicating an item copies its rules to the new owner when they have `item.rules`; otherwise the copy has no rules.
- **Debugging:** **Check** reads whether one rule would run for you now: which conditions pass, where it would stop and which actions it would run. Nothing happens, chance always passes, and cooldown and once-per-person memory are ignored. **Run now** runs the rule for real as if you had used the item, with cooldown, chance and memory applying. It answers "Running." and its steps arrive as private messages, so a rule with a wait finishes in its own time. **Watch rule traces** sends you the same steps privately each time the item's rules run, including why a rule was skipped. Each action's step ends "done." or says why it did nothing, such as "skipped, count needs a number." for a value that doesn't fit the variable, a missing sound or setting, a Pick random with no choices, or Roll dice with a count or sides that isn't a finite number. Later actions still run, and a once-per-person rule still counts that person, since its conditions passed. Roll dice clamps a finite count to 1 to 100 dice and sides to 1 to 100.
- A rule whose kind is no longer available, or that names an undeclared variable, is kept as written, skipped, and listed in **World issues**.

## Presets

The add-item list shows presets after the base types. A preset is a base type with a ready-made title, settings, variables and rules, edited like any other item of that type. **Switch**, **Sign**, **Wheel**, **Coin**, **Magic 8-ball**, **Dice** and **Teleporter** are widgets whose rules decide what a use does. Each widget has a **Use cooldown**, one second by default; the Wheel starts at four seconds, the Magic 8-ball at three, the Coin at two, and a Sign at none, so it can be read again right away. A wheel, coin or 8-ball keeps its choices in a **spaces** variable shown in its properties; its rule waits (three seconds for the Wheel, two for the 8-ball, one for the Coin), picks one and tells the spinner and the others. The coin plays `/sounds/coin.ogg`. Dice show **number** and **sides** in their properties. A roll is announced to the roller and people nearby, and the numbers and total follow half a second later. When an item has a use sound, using it plays that sound instead of the locate blip. Preset rules run without an author until someone saves an edit to them and becomes their author. Duplicating an item keeps its unedited preset rules even when the copier may not write rules. A **Teleporter** keeps its destination in a **destination** variable shown in its properties, written `x, y, z` with `z` the platform's elevation, starting at `0, 0, 0`. Its rule teleports the user there, tells them "You teleport to {result}." and tells everyone on the grid. It hums `/sounds/whirr.ogg` within 5 squares.

## Sharing one item

Choose **Export template** from the item's actions and copy the JSON. Another builder can choose **Import template** in **Add item**, paste the text and review it before placing a new item on their square. Editing either item leaves the other one alone. Export leaves populated rule defaults implicit when needed to keep a compact imported template within the size limit.

Templates keep the title, description, tags, settings, footprint, built-in sounds, rules and starting values. A player who has already scored points or used a once-per-person rule starts fresh on the new item. Whiteboard messages, piano recordings, live radio information and the contents of containers stay in the original world.

You can export an item you may edit. For linked items, you also need permission to edit the shared definition. A linked switch starts in the state saved in the definition, even if someone has since flipped that copy. An independent switch has one saved state, so it keeps its current setting. Edit and duplicate locks still apply. To import, you need permission to create the item and edit it. Sharing rules or variables in either direction also requires permission to write rules. This includes radios, which have built-in rules.

A template cannot carry a link to a particular item or a direct web or stream address. The grid names the rule and setting to change and says what to do. Rule numbers match the list in **Rules**. To share a rule that names an item, change that setting to the item selected by **Choose**, or to a tag or any item where the rule offers that. Otherwise remove the action, because **Rules** cannot clear an item once one is chosen. An action whose item was never chosen travels as it is. The preview names the first five such settings and counts the rest, and the new owner chooses the items in **Rules** after placing.

Built-in sound paths work across grids. For a sound chosen from the library, the template carries its name and kind. This includes built-in recordings and local ambiances. The preview names the local sound it will use if exactly one matches and can play in that field. Otherwise it says the sound will be left out. For example, two recordings named Spin on the receiving grid would make that choice ambiguous. The preview describes the first five library references and counts further matches and omissions. A matching name can still mean different audio on another grid. Check the local sound before sharing the new item. No files are copied. A playlist travels the same way, as its name and the kind playlist. Its entries stay behind. The receiving grid's own playlist of that name supplies the sounds. An emitted sound, a use sound and Play sound can all take one. The Random, Sequential or Shuffle setting of a use sound or Play sound travels with it. A radio's playback mode does not, and the new item starts each list from the beginning. A playlist with no usable sound left counts as missing. When a rule picks its sound as it runs, from **Choose** or a variable, the preview says so. Give such a variable sound names, which each grid looks up in its own library. Ordinary authored text such as `Sound:Bell` or `ultrasound:x9` travels unchanged. If a rule uses authored text as a dynamic sound reference, check its meaning on the receiving grid. When a Play sound is left without a sound, the preview reminds the new owner to choose one in **Rules**.

The grid checks the builder's permissions, quota and the entire footprint again when placing the item. It also places only what the preview described. If your square, a setting or a matched sound changed while the question was open, nothing is placed and the grid asks you to check the template again. The new owner becomes the author of every imported rule, even one that started in a built-in preset. Importing never runs the rules. The preview describes the first six teleport actions and counts any others. Check the remaining destinations in the template text before placing the item. Fixed coordinates may lead somewhere different in this world. For destinations calculated by rules, the grid reports starting coordinates when available. The rule can change them before it teleports anyone.

To try a game, copy the [Hi-Lo template](examples/hi-lo.json) into **Import template**. Use the widget and guess **Low** for 1 through 5 or **High** for 6 through 10. Its rule rolls a ten-sided die and tells just you the result. Each player answers independently. Open **Rules** to see how Choose, Random number and Go to work together.

## Shared Item Behavior

The grid chooses inspection rows, editable fields and available actions for each item instance. The browser client uses the returned order and display values. A map selection asks the grid which items occupy the selected cell, including overlapping items and multi-cell footprints.

- Items are server-authoritative.
- A user may carry up to `items.max_carried_items` items (default `50`, positive integer in server config). Pickup permissions still apply; reaching the limit rejects further pickups without changing held items.
- A user may own up to `items.max_items_per_user` items (default `500`). Placing another item is rejected until they delete one, and transfers to a user already at the limit are rejected. Transfers must name an existing account.
- Adding and deleting items share a per-connection rate limit (default 10 per 10 seconds); edits have their own limit (default 60 per second). Both are under `[rate_limits]` in server config.
- All held items follow movement, teleport, and elevator travel. They stay with the player's account when the player logs out, disconnects, signs in elsewhere or the grid restarts, and are back in hand at the next login. Offline, they are out of the world: nobody can find, hear, pick up or use them, their rules don't run, and they still count toward their owner's item limit. Rejoining fires no pickup, drop or hand rules and keeps their variables. Ownership is unchanged.
- Deleting an account keeps the items it owns. The grid puts everything the player held on supported ground. It tries the grid start first, then searches for a platform that fits the item from the lowest floor up. This also applies when loading a world or restoring a checkpoint with a missing holder. Banned players keep their inventory. If an item fits nowhere, the grid keeps it under **Deleted account** in **Administration > Recover stowed items** so an admin can recover it once there’s room.
- **Recover stowed items** (`item.recover`, admins only by default) lets you place an offline player’s item where you stand or return it to the owner’s inventory. Recovery preserves ownership, contents, quantity, linked definitions and protection. It overrides locks and never merges stacks, so a return needs a free carrying slot.
- Use, secondary use, edit, inspect, and management offer held items alongside items on the current square.
- “Hand to user” moves a held item without changing ownership. Recipients must be online, on the same floor within five squares (including diagonals), have a free carrying slot, and have pickup permission for that item.
- “Transfer ownership” changes ownership of a ground item or an item in your hands without moving it or changing its carrier. You can select a distant ground item from the item list or map. Recipients may be offline, distant, or carrying their maximum number of items.
- Global per-type fields are injected by the server and are not persisted per-instance:
  - `capabilities`
  - `useSound`
  - `emitSound`
  - `useCooldownMs` (from item catalog)
  - `emitRange` (spatial range in squares)
  - `directional` (directional attenuation enabled)
- Instance fields are persisted in `server/runtime/items.json`.
- Read-only inspect fields include `createdBy` and `updatedBy` for ownership/change tracking.
- Every item has a server-owned `z` height and footprint. Item interaction compares the full `x`, `y`, `z` position.

## Shared emitted sound controls

Items with sound playback use the **Emitted sound** field. Ordinary emitters loop the entire playlist while enabled. Each emitter keeps its own position even when several use the same list. Signs and whiteboards have no emitter. The clock retains its ticking sound by default, and the Teleporter preset emits `/sounds/whirr.ogg`. Other eligible items start with no emitted sound. Choose **No sound** to disable the emitter.

Emitted sound appears first in the audio settings, followed by its volume, range, speed/pitch, tempo, delays, effect, and direction settings.

Volume, range, speed/pitch, tempo, initial delay, loop delay, effect, and directional controls appear only when an emitted sound is set. Facing additionally requires directional audio; the Effects submenu lists the controls for each stage. Existing type-specific ranges remain in place, including the piano's `5..20` range shared with its notes, which remains visible even without an emitted sound. Emitted audio uses the Items layer and follows the item's location, including while carried. Hearing range includes height at the same scale as horizontal distance. Directional emitters aim along a horizontal compass bearing.

Radios use the same sound library and effects as other emitters. Their own playback controls include on/off, channel selection, and now playing.
In a sound field, choose **Link** to reuse a saved station or **Sound** to use an uploaded or built-in resource. New and saved links accept public HTTP or HTTPS URLs, including stations on ports such as 8000. Existing stations appear under **Link** when the grid loads the world.

## `radio_station`

### Defaults
- Title: `radio`
- Params:
  - `emitSound=""`
  - `enabled=true`
  - `mediaChannel="stereo"`
  - `emitVolume=50`
  - `emitEffects=[]`
  - `stationName=""` (server-managed, read-only)
  - `nowPlaying=""` (server-managed, read-only)
  - `facing=0`
  - `emitRange=10`
- Global:
  - `useSound=none`
  - `emitSound=none`
  - `useCooldownMs=1000`
  - `emitRange=10`
  - `directional=true`

### Use
- `use` runs the radio's starting **Switch** rule: it flips `enabled`, tells the user privately and tells everyone else on the grid. Edit the rule to change its wording or reach.
- `secondary use` reports now-playing metadata (`Playing <song> from <station>`), or `<title> is off` when disabled.
- A radio can use a playlist of stations, recordings or both. Its item actions offer Next station or track, Previous station or track, Repeat, Shuffle and Random. With Shuffle and Random off, playback follows list order. These are shared controls for anyone who can operate the radio. Other radios can use the same playlist with their own selections.

### Validation
- `mediaChannel`: `stereo | mono | left | right`
- `emitVolume`: integer `0..100`
- `emitEffects`: ordered effects applied to the emitted audio.
- `facing`: number `0..360` with step `1`
- `emitRange`: integer `5..20`
- `stationName` / `nowPlaying`: server-fetched metadata fields; not editable by clients.


## `clock`

### Defaults
- Title: `clock`
- Params:
  - `timeZone="America/Detroit"`
  - `use24Hour=false`
  - `topOfHourAnnounce=true`
  - `alarmEnabled=false`
  - `alarmTime="12:00 AM"`
- Global:
  - `useSound=none`
  - `emitSound=sounds/clock.ogg`
  - `useCooldownMs=1000`
  - `emitRange=10`
  - `directional=false`

### Use
- Broadcasts a spoken EL640-style time announcement as spatial audio from the clock position.
- No text chat line is emitted for clock `use`.

### Validation
- `timeZone` accepts the values in `TIME_ZONE_OPTIONS` in `server/app/items/types/clock/definition.py`. The list covers every modern standard UTC offset globally plus regional representatives and distinct seasonal clock changes. For example, Phoenix stays on UTC-7 when Denver advances, and Sydney advances when Brisbane stays on standard time. Antarctica uses station zones, and `Etc/GMT+12` represents the uninhabited UTC−12 offset.
- `use24Hour`: boolean or on/off style input
- `topOfHourAnnounce`: boolean or on/off style input
- `alarmEnabled`: boolean or on/off style input
- `alarmTime`: `HH:MM` when `use24Hour=true`, otherwise `H:MM AM/PM`
  - Visible only when `alarmEnabled=true` (`visibleWhen: {"alarmEnabled": true}`)

### Audio
- Spoken clock assets live under `client/public/sounds/clock/el640/`.
- Top-of-hour routine (when enabled) uses `hour1.ogg` + time phrase + `hour2.ogg`.
- Alarm routine (when enabled and time matches) uses `announcement.ogg` + time phrase + `alarm.ogg`.

## `widget`

### Defaults
- Title: `widget`
- Params:
  - `enabled=true`
  - `directional=false`
  - `facing=0`
  - `emitRange=15`
  - `emitVolume=100`
  - `emitSoundSpeed=50`
  - `emitSoundTempo=50`
  - `emitInitialDelay=0`
  - `emitLoopDelay=0`
  - `emitEffects=[]`
  - `useSound=""`
  - `emitSound=""`
- Global:
  - `useSound=none`
  - `emitSound=none`
  - `useCooldownMs=1000`
  - `emitRange=15`
  - `directional=false`
  - `emitSoundSpeed=50`
  - `emitSoundTempo=50`
  - `emitInitialDelay=0`
  - `emitLoopDelay=0`

### Use
- `use` runs the widget's rules and plays `useSound` when configured. A plain widget has no rules; the Switch preset's rule toggles `enabled`.

### Validation
- `enabled`: boolean or on/off style input
- `directional`: boolean or on/off style input
- `facing`: number `0..360` with step `1`
- `emitRange`: integer `1..20`, default `15`. Shown as **Sound range** even when no looping sound is set. It applies to both emitted and use sounds, measured from the widget's nearest edge.
- `emitVolume`: integer `0..100`
- `emitSoundSpeed`: integer `0..100` (`0=0.5x`, `50=1.0x`, `100=2.0x`) for speed/pitch
- `emitSoundTempo`: integer `0..100` (`0=0.5x`, `50=1.0x`, `100=2.0x`) for tempo
- `emitInitialDelay`: number `0..300` with `0.1` step/precision; delay in seconds before emitted audio starts after enable
- `emitLoopDelay`: number `0..300` with `0.1` step/precision; delay in seconds between each emitted loop playback
- **Effects** edits an ordered chain on the emitted sound. The chain applies to each emission, including a single play.
- `useSound`: empty, filename (assumed under `sounds/`), or full URL
- `emitSound`: empty, filename (assumed under `sounds/`), or full URL

Choose a sound from the grid library in either field. Use sound accepts recordings. Emitted sound also accepts live streams and playlists. Existing direct sound references keep their current source until you choose a replacement.

## `piano`

The server supplies each player's available piano actions and settings shortcuts. The command list refreshes on entry and uses current recording ownership, saved recording and edit permissions. A player can always leave piano mode or open help.

### Defaults
- Title: `piano`
- Params:
  - `instrument="piano"`
  - `voiceMode="poly"`
  - `octave=0`
  - `attack=15`
  - `decay=45`
  - `release=35`
  - `brightness=55`
  - `emitRange=15`
- Global:
  - `useSound=none`
  - `emitSound=none`
  - `useCooldownMs=1000`
  - `emitRange=15`
  - `directional=false`

### Use
- Announces that the user begins playing the piano (client enters piano key mode).
- Piano mode controls include `,` to start/stop recording (max 30s) and `.` to play saved recording.
- Recordings are stored on the item (server-authoritative), so nearby users hear playback.
- Notes and release tails follow the live item position, listener facing, and shared wall/door transmission. Standard and HRTF modes use the same routing; held items on the listener square stay centered.

### Validation
- `instrument`: `piano | electric_piano | guitar | organ | bass | violin | synth_lead | brass | nintendo | drum_kit`
- `voiceMode`: `poly | mono`
- `octave`: integer `-2..2`
- `attack`: integer `0..100`
- `decay`: integer `0..100`
- `release`: integer `0..100`
- `brightness`: integer `0..100`
- `emitRange`: integer `5..20`
- Instrument changes reset `voiceMode`/`octave`/`attack`/`decay`/`release`/`brightness` to instrument defaults.

## Elevators

Elevators are World Builder structures rather than items. See [Floors and elevators](runtime-flow.md#floors-and-elevators).

## Adding A New Item Type (Plugin Discovery)

Server is the source of truth for item type definitions and metadata. The client consumes server `welcome.uiDefinitions` and only provides UX/runtime behavior.

For a full copy/paste example with plain-English explanation, see `docs/item-type-template.md`.

1. Server item package: add a new folder under `server/app/items/types/<item_type>/` with:
   - `definition.py` (defaults/capabilities/metadata/options)
   - `validator.py` (`validate_update`)
   - `actions.py` (`use_item`)
2. Server plugin: add `server/app/items/types/<item_type>/plugin.py` exporting `ITEM_TYPE_PLUGIN` with:
   - `type`
   - `order`
   - `module`
   The server auto-discovers plugins at boot, so no central registry edit is needed.
3. Server/client protocol/state models are now string-based for item type ids; for generic types no enum/union list updates are required.
5. Client runtime behavior: add `client/src/items/types/<item_type>/behavior.ts` only if custom client runtime is needed (for example piano mode).
6. Tests: add or update server tests under `server/tests/` for use/update validation, unknown-key stripping, and `uiDefinitions` completeness.

### Example Shape

A minimal new item type usually needs:

- Catalog defaults:
  - `default_title`
  - `default_params`
  - `use_sound` / `emit_sound`
  - `use_cooldown_ms`
- Handler behavior:
  - validate params on update
  - build self/others use messages
  - optionally return delayed result text

Select **Edit item** in the item list or on the map to edit a ground item from any square, or to edit one you are holding. Each update requires edit-all permission or ownership with edit-own permission. An item held by another player cannot be edited.

Whiteboard lists, writer labels/limits and Replace/Erase confirmation are
server-authored ordinary item interactions rendered by shared controls in both
clients. Adding an ordinary interaction to another plugin requires no new
client mode. Signs keep their existing read-on-use behavior.

Signs use the shared text capability for their bounded content and private read
action. Whiteboards use the same bounded-text policy engine for message content
and the shared interaction capability for opening read/write views. Their
message IDs, stale-content checks, trimming rules and length limits remain owned
by the whiteboard package.

The optional listening waypoint demonstrates this with a listener-specific readout
of one public playlist shared by several waypoints. [Listening waypoint example](examples/listening-waypoint/README.md)
## Contents

Authors can open **Contents** from an item's actions. They can create an item inside, move an eligible existing item inside, or return a child to the grid or their inventory. A child can have Contents of its own. A container can be picked up or dropped with its contents intact. Empty it before deleting it.

Contained items have no independent map presence or audio. Their rules and settings stay with them, and existing Create item and Exchange references can still use them as sources.

**Stock** sets how many copies Create item and Exchange can issue from a contained source. A new source has Unlimited stock. Set a number to limit issuance or set it to zero to stop issuing copies until you restock it. Stock counts units, including units added to a stack or set down when hands are full. A failed issue or exchange leaves the stock and any payment in place.

**Duplicate here**, Create item and Exchange copy a container with all of its nested contents. Each copy gets fresh IDs, independent stock for its contents, and fresh rule state. A copied rule that referred to an item in the original subtree points to the corresponding copy. References outside the subtree keep pointing to the same source. The grid checks duplication rights on every child and counts every copy toward the recipient's ownership limit before publishing anything.

### Playlist variations

A widget needs a **Used** rule before it offers Use. For a widget's **Use sound** or a rule's **Play sound**, choose a playlist and set its selection mode. Random chooses any usable recording, Sequential follows the list and wraps, and Shuffle plays each entry once per round. Nearby players hear the same choice. Each field or action has its own order, independent of private previews and continuous playback.
