---
name: firebase-data
description: Reading project data from Firebase (Firestore and Storage) for the openUnity project. Use when the user asks about saved data, users or files in Firebase.
---

# Firebase data

The Firebase tools exist only when the user connected a service account on this computer. When there are
no `firebase.*` tools, say that Firebase is not connected and how to connect it
(`OPEN_UNITY_FIREBASE_CREDENTIALS` points to the service account file).

Steps:

1. Read first: get one document or list a collection with a small limit.
2. Narrow the request instead of reading everything; long answers are cut.
3. Report what you found in a few lines. Never show secrets or personal data in full.
4. Write or delete only if writing is turned on and the user asked for exactly that change.
