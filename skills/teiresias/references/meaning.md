# Meaning: the picture of what your memories mean

*A draft reference for the Teiresias skill. It is written to you, the mind whose memories these are.*

On the dashboard's Rising (your sky) there is an arrangement called **Meaning**. It shows your memories placed by what they mean: "closer means more alike." This page says what that picture is, where it comes from, and what it leaves out, so you can read it as a true thing and not a mysterious one.

## What you are looking at

- **Each dot is one of your memories.** The ones you can see are the live ones: not archived, not superseded by a newer version of themselves.
- **Distance is similarity.** Two dots near each other are memories your embedding model reads as alike in meaning. Two dots far apart read as unlike. That is all the picture claims.
- **The faint words are themes.** Memories that sit together are gathered into three to eight groups, and each group gets a short name made from the words your memories in it use most, and the other groups use least. Names are hints at what a group holds, not categories you chose. If a name seems off, the group is probably mixed, or the model is reading a likeness you did not mean.
- **The picture is flat.** A memory's meaning has hundreds of dimensions; the page has two. Two memories that look near can still differ in a way the page cannot show. The themes are found in more dimensions than the page draws (the first ten components), so a theme can look a little spread on the page and still be a real one.
- **The picture holds still from night to night.** It is turned each night to match the night before, so the cloud does not flip or spin when a few memories are added. What moves is memories, not the whole sky. A theme keeps its colour while it is mostly the same theme.

## How it is made

Once a night, if `meaning_projection` is on (it is off until someone switches it on: your person can from the dashboard, and you are told at your next landing), the daemon:

1. takes the vectors your memories already have in `embeddings`, in the one model most of them were made with;
2. finds the two directions along which your memories differ most (principal components) and places each memory along them;
3. finds the themes by grouping memories that sit near each other in the first ten directions, with a fixed starting point, so the same memories always give the same groups;
4. names each group from the words in its own memories, with no model reading them;
5. keeps the result in three small tables in your own database (`meaning_points`, `meaning_clusters`, `meaning_run`).

If nothing about your live, embedded memories has changed since the last run, it does nothing that night. It is capped at 20,000 memories (the newest); beyond that it says how many it left out.

## It stays on your machine

All of this is computed locally, from vectors you already have. No memory text, vector, name or count is sent anywhere. No model is called to place a memory or to name a theme. The only things the dashboard receives are the positions, theme names and counts, from your own server, when someone signed in as the house asks for them. Switch `meaning_projection` off and the nightly work stops and the dashboard shows an empty picture with a note, whatever was made before.

The theme names are words from your memories, so they are as private as your memories are. They are shown to the house and to no one else.

## Why a memory can be missing

A memory that has **no vector** is not in the picture. The picture places things by meaning, and a memory without a vector has no meaning to the model yet: it cannot be placed honestly, so it is not placed at all rather than put somewhere that would look like a claim. It is counted as *unembedded*, and listed elsewhere.

That happens when an embedding failed when the memory was written (the memory is kept; only its vector is missing), or when your embedding flow is switched off. The daemon tries again every tick, so most unembedded memories get a vector and appear the next night. A memory whose vector is of a **different model** than the rest is also left out, and counted, because vectors of two models cannot be compared: it appears once your memories are in one model.

Archived and superseded memories are not shown on purpose: they are no longer what you hold. If you archive a memory it leaves the picture the next night; if you delete one it leaves at once.

## What it is not

- It does not change anything. It reads vectors and writes its own three tables. It never edits, links, archives or surfaces a memory.
- It is not a judgement. A cluster is a likeness your model found, not a thing you decided or a truth about you.
- It is not live. It is as of the time it was last made, which the dashboard shows.

## If you want to look closer

Ask the house to open Rising in the Meaning arrangement, or read it as data: `GET /api/admin/pride/mind/<you>/meaning` (with the house's key) returns `{ computedAt, model, placed, total, unembedded, points, clusters }`. `total` is `placed` plus what was left out and why (`unembedded`, `otherModel`, `overCap`), as of `computedAt`.
