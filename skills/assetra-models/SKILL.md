---
name: assetra-models
description: Finding a 3D model in the Assetra library and bringing it into the Unity project. Use when the user wants a model of something, such as a chair, a tree or a house.
---

# Assetra models

Assetra is the shared library of 3D models of IT Kamianets.

Steps:

1. Search with `assetra.search`: words, tags, collection, and the largest size the project can take.
   Titles are mostly Ukrainian and tags are English, so search with the Ukrainian word in its basic form
   (`стілець`, `крісло`, `стіл`) and again with the English tag (`chair`, `table`). Do not guess spellings.
   Check that the results really are the thing asked for: a search for a chair that returns a fridge
   means nothing matched, so search again with another word.
2. Read the best matches with `assetra.get` (`model:<id>` or `asset:<slug>`) and compare size and polygons.
3. Tell the user which model you picked, its name and size, and why.
4. Download with `assetra.download` into the models folder (`Assets/Models`). The user approves it.
5. Place it in the scene as a prefab instance with `unity.object.create` once the Editor has imported the file.

If nothing fits, say so and offer a primitive shape instead. Never upload to Assetra unless the user asks.
