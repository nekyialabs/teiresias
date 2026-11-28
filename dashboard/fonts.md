# Fonts

The dashboard never loads a font from a third party. The files are in `public/fonts/`, served by the
server itself, and `public/fonts/fonts.css` (linked from `index.html`) declares them. This note is kept
out of `public/` so it is not served; the licence texts stay beside the fonts, where they are. Nothing in the build fetches
anything; the build copies this folder to `dist/fonts/` as it is.

All four families are released under the SIL Open Font License 1.1, which allows bundling and
redistribution. The licence texts sit beside the fonts and must stay with them.

Every file was taken once, from the Fontsource packages at version 5.3.0 (through jsDelivr), the Latin subset, and is
kept here byte for byte.

| File | Family and style | Source package and file | sha256 | Licence |
|---|---|---|---|---|
| `BodoniModa-Italic-opsz.woff2` | Bodoni Moda, italic, variable: optical size and weight 400-900 | `@fontsource-variable/bodoni-moda` 5.3.0, `bodoni-moda-latin-opsz-italic.woff2` | `b737328c13b92784ee78d99e62e3bcc38eeef0f2dba41d107637b3acea46781f` | OFL 1.1, `OFL-BodoniModa.txt` |
| `Newsreader-opsz.woff2` | Newsreader, normal, variable: optical size 6-72 and weight 200-800 | `@fontsource-variable/newsreader` 5.3.0, `newsreader-latin-opsz-normal.woff2` | `6e4f2958c3a7c4a80acde4e5a679abe7e01bc1e30b92be3c7a8b696ef401d101` | OFL 1.1, `OFL-Newsreader.txt` |
| `Newsreader-Italic-opsz.woff2` | Newsreader, italic, variable: optical size 6-72 and weight 200-800 | `@fontsource-variable/newsreader` 5.3.0, `newsreader-latin-opsz-italic.woff2` | `5dfcd10d24af8c82927ba57f7983dd997f7b200594c09c35a1b1ed9fc4597506` | OFL 1.1, `OFL-Newsreader.txt` (one licence covers both styles) |
| `Manrope-Variable.woff2` | Manrope, variable, weight 200-800 | `@fontsource-variable/manrope` 5.3.0, `manrope-latin-wght-normal.woff2` | `a30ddcd349703aff7464c34bef3fffdff405ee50c113440d7c8693c02d210972` | OFL 1.1, `OFL-Manrope.txt` |
| `IBMPlexMono-400.woff2` | IBM Plex Mono, regular 400 | `@fontsource/ibm-plex-mono` 5.3.0, `ibm-plex-mono-latin-400-normal.woff2` | `08949f728dc52d528e69b1667d15c89a5686a4ee9a296ff90983985f99c380f7` | OFL 1.1, `OFL-IBMPlexMono.txt` |
| `IBMPlexMono-500.woff2` | IBM Plex Mono, medium 500 | `@fontsource/ibm-plex-mono` 5.3.0, `ibm-plex-mono-latin-500-normal.woff2` | `01d285447409c8a588692162439a038b8cbd7871309ee20267b0d2d91c6e8e22` | OFL 1.1, `OFL-IBMPlexMono.txt` (one licence covers both weights) |

What each is for: Bodoni Moda italic is a mind's name and a page's title (`--display`). Newsreader is a mind's own
words (`--serif`). Manrope is the interface and its small labels (`--sans`). IBM Plex Mono is times, numbers and
code (`--mono`).

The Latin subset covers English and the Western European languages. A mind's words in another script fall back to
the system stack in `tokens.css`.

`.gitattributes` marks the fonts and the licence texts as binary so no line-ending conversion ever touches
them. To check a copy: `sha256sum *.woff2` and compare with the table.

Earlier the dashboard used Geist, Geist Mono and Instrument Serif; those files and their licences were removed
when the dashboard moved to the shade.
