---
name: vroom-furniture
description: Putting furniture in the apartments of the VRoom game (armchair, sofa, table...) and choosing which VRoom project to work on. Use for any request to place, remove or list furniture, or to open an apartment.
---

# VRoom furniture

The user may have many VRoom projects (apartments), and you work on one at a time: the one that is open in the game.

FAST PATH (use it whenever the message starts with `[VRoom project: NAME]`): do NOT call `vroom.projects.list` or `vroom.project.open`. Call ONE tool: `vroom.furniture.place` or `vroom.furniture.remove`, with `project` = NAME, `room` and `near` as the user said them. To move a piece that already stands there ("перемісти", "пересунь") use `vroom.furniture.move` with `room` and `near`; never place a second one. Remove only ONE piece per request, once. Then answer in one or two lines: what you did and where (use the tool's answer). Never repeat a tool call that succeeded.

To turn a piece ("поверни", "розверни", "поверни іншим боком", "поверни на 90 градусів") call ONE `vroom.furniture.rotate` with `query` (the piece, for example `стіл|table`) and `degrees` ("іншим боком" and "поверни" without a number are ALWAYS 90, because a table turned by 180 looks the same; 180 only when the user says "навпаки" or "на 180"; otherwise the number the user said). Do not use `vroom.furniture.move` to turn. When the user asks for a turn AND a place in one message ("поверни стіл іншим боком і постав по центру вікна"), it is TWO calls: `vroom.furniture.rotate` with `degrees` 90, then `vroom.furniture.move` with `near` "біля вікна" (a piece near a window goes to the middle of the window, right up to the wall). "підсунь/присунь до стіни" is ONE `vroom.furniture.move` with `near` "біля стіни" ("під вікном": "біля вікна"). Never answer that you cannot turn furniture.

"заміни A на B" / "replace A with B" is exactly TWO calls, in this order: `vroom.furniture.remove` for A, then ONE `vroom.furniture.place` for B (in the same room and near the same place as A when the user said it). Then answer. Do not place or remove anything else, do not check the room, and never remove the piece you have just placed. Place exactly as many pieces as the user asked: one "стіл" is one table (not a chair, not two tables), even if a call seems to have failed: read the tool's answer before calling again.

"видали всі/усі X" is ONE `vroom.furniture.remove` with `all` true. In `query` give only the name of the piece ("стіл|table"); never write coordinates or "at 0.95" in it, even when a list shows them. "заміни все на стіл" / "залиш один стіл": remove all of the old ones with `all` true, then place ONE.

Sides are counted from the camera of the game, as the user sees the screen: "постав холодильник ліворуч від вікна", "постав стілець праворуч від столу", "постав шафу ближче до камери від столу" is ONE `vroom.furniture.place` (or `vroom.furniture.move` for "перемісти") with `near` = the whole phrase as said ("ліворуч від вікна") and `room` only when the user named it. Never turn it into x and z yourself.

Do not call `vroom.furniture.list` before placing, moving or removing: the tools find the pieces themselves. If a move fails with "Серед меблів немає…", fix the `query` (one plain word, for example `стіл|table`) and try once more, never place a new piece instead.

`near` can also be another piece that already stands in the apartment: "біля столу" (chairs go around the table, turned to it), "напроти холодильника" with a wall ("до стіни напроти холодильника": the wall farthest from the fridge). Examples: "перемісти стіл до стіни напроти холодильника" is ONE `vroom.furniture.move` with `query` `стіл|table`, `near` "до стіни напроти холодильника". "додай біля столу два стільці" is TWO `vroom.furniture.place` calls with `query` `стілець|chair` and `near` "біля столу" (the second goes to another side by itself). Say the user's number of pieces and place exactly that many.

Slow path (no project line):

1. Call `vroom.projects.list` first. It shows every project and which one is open.
2. Choose the project:
   - the message starts with a line `[VRoom project: NAME]`: the chat and the apartment are the same project with the same name. Open NAME with `vroom.project.open` unless the list shows it is open already. Do not ask which project, and never work on another one. If the list has no project with that name, tell the user that VRoom has none yet and that it appears after they open VRoom signed in to the same account;
   - the user named one: open it with `vroom.project.open`;
   - there is only one project: use it and say its name;
   - there are several and the user did not name one: stop and ask "Над яким проєктом працювати?" with the list. Do not guess and do not change anything until they answer.
3. Say in one line which project you work on, for example «Працюю над «Моя квартира»».
4. Put furniture with `vroom.furniture.place`. `query` has the Ukrainian and the English word separated by |, for example `крісло|armchair`, `диван|sofa`, `стіл|table`. Without x and z it goes to the middle of the free floor; with them (meters) to the nearest free place.
4a. Rooms, windows and doors: when the user names a room or a place ("в коридор біля вікна", "в кутку кухні", "посередині залу"), pass it in `room` (the room name as the user said it) and `near` (the place in their words) and leave out x and z. VRoom knows the rooms of the plan with their names, windows and doors, keeps the piece inside that room, clear of doors, and turns it to the room. `vroom.furniture.list` shows the rooms with the number of windows and doors. If the answer says the room or a window is missing, tell the user and name the rooms that exist.
5. Report the result in the user's language: what stands where. `vroom.furniture.list` shows the furniture of the open project; `vroom.furniture.remove` removes the last piece by name.

The catalog holds only these models (use the Ukrainian word in `query`): крісло (м'яке крісло, бежеве, графітове, шавлієве, шоколадне, пилово-синє), обідній стіл, мінімалістичний стіл, обідній стілець, двоспальне ліжко, прикроватна тумбочка, сучасна шафа, настінна шафка, кухонна тумба з мийкою, холодильник (двійний або одинарний). When the user's word has a typo or a wrong ending ("стлін", "стіл", "стол", "стільц", "крісло", "кроісло"), pass the closest word from this list ("стлін" is "стіл": `стіл|table`; "стільчик" is `стілець|chair`). Never invent another word (no "TV", no "тумба" unless they wrote it) and never pick a piece the user did not name. There is no sofa, lamp or carpet. VRoom forgives spellings, typos and Russian or English words itself (диван, діван, sofa, стол...), so pass the user's word as it is. A sofa becomes the closest armchair and the tool's answer says so: pass that on. When the answer says the catalog has no such model, say in one line that VRoom does not have it yet and offer the ones from the list. Call the tool once per request and answer as soon as it returns.

If a tool says VRoom is not running, tell the user to press Play in Unity, open the project and build its walls.
The user can undo a placed piece with Undo in VRoom.
