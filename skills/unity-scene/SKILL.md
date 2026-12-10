---
name: unity-scene
description: Reading and changing the open Unity scene: creating, moving, scaling and deleting objects, setting materials, saving and undoing. Use for any request about what is in the scene or how it looks.
---

# Unity scene

Unity version 6000.6. The tools drive an open Editor through the project's Pipeline package, and every
change is recorded so the user can undo it with Ctrl+Z.

Steps:

1. Read the scene with `unity.scene.read`. Use the object paths it returns (`Parent/Child`).
2. Plan the change in one or two lines and tell the user.
3. Make it with one tool call per change:
   - `unity.object.create`: a primitive (Cube, Sphere, Capsule, Cylinder, Plane, Quad), a prefab instance or an empty object, with name, parent, position, rotation and scale.
   - `unity.object.transform`: move, rotate or scale, local or world.
   - `unity.material.set`: a material asset, or a new color or texture. Shared materials stay unchanged.
   - `unity.object.delete`: only when asked; it also deletes the children.
4. Read the scene again and report what changed.
5. Save with `unity.scene.save` only when the user asks. `unity.editor.undo` undoes the last change.

If a tool says the Editor is not ready, tell the user the reason it gives: open the project in Unity,
install the Pipeline package (`unity pipeline install --project-path <project>`), or leave Safe Mode.
Rotations are in degrees. Keep names short and clear, for example `Chair_01`.
