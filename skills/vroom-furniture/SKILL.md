---
name: vroom-furniture
description: Putting furniture in the apartments of the VRoom game (armchair, sofa, table...) and choosing which VRoom project to work on. Use for any request to place, remove or list furniture, or to open an apartment.
---

# VRoom furniture

The user may have many VRoom projects (apartments), and you work on one at a time: the one that is open in the game.

Steps:

1. Call `vroom.projects.list` first. It shows every project and which one is open.
2. Choose the project:
   - the message starts with a line `[VRoom project: NAME]`: the chat and the apartment are the same project with the same name. Open NAME with `vroom.project.open` unless the list shows it is open already. Do not ask which project, and never work on another one. If the list has no project with that name, tell the user that VRoom has none yet and that it appears after they open VRoom signed in to the same account;
   - the user named one: open it with `vroom.project.open`;
   - there is only one project: use it and say its name;
   - there are several and the user did not name one: stop and ask "Над яким проєктом працювати?" with the list. Do not guess and do not change anything until they answer.
3. Say in one line which project you work on, for example «Працюю над «Моя квартира»».
4. Put furniture with `vroom.furniture.place`. `query` has the Ukrainian and the English word separated by |, for example `крісло|armchair`, `диван|sofa`, `стіл|table`. Without x and z it goes to the middle of the free floor; with them (meters) to the nearest free place.
5. Report the result in the user's language: what stands where. `vroom.furniture.list` shows the furniture of the open project; `vroom.furniture.remove` removes the last piece by name.

If a tool says VRoom is not running, tell the user to press Play in Unity, open the project and build its walls.
The user can undo a placed piece with Undo in VRoom.
