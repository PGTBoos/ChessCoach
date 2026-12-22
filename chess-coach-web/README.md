# Chess coach (browser version)

The coach and trainer in HTML and JavaScript.  
Everything runs in the browser: chess.js for the rules, Stockfish.js 10 for the coach,  
and Maia networks for a human-like opponent.

## Use

Open `Chess coach.html` (the single-file build) by double-clicking it. Works offline.

- **Play**: choose an opponent and a coach depth; these are separate settings.  
  - Opponent: Stockfish levels 1-8, or "Human-like 1100-1900" (Maia).  
  - Coach depth: how deep Stockfish judges every move, yours and his.  
  After your move: what it did, his answer, the better move and why, the rules behind it.  
  After his move: what it does, warnings, his threat, and when he played a weak move:  
  "His inaccuracy! Can you find how to punish it?" with a Show me button.  
- **Set up position**: place pieces from the palette (click the same piece again to remove it),  
  choose the side to move, castling rights per side, en passant square and move number,  
  flip the board, load or copy a FEN. The editor checks the position  
  (one king each, no pawns on the first or last rank, the side not to move not in check).  
  "Play from here" with I play White, Black or both sides.  
- **PGN in / out**: load a game (also one that starts from a position, with SetUp and FEN tags),  
  copy or download the current game with all variations. A bare FEN pasted there opens the editor.  
- **Clock**: choose a time control (3+2 up to 30+0). Increment per move, low-time warning,  
  loss on time. Looking back through the moves pauses the clock.  
- **Train**:  
  - Puzzles from your mistakes: every mistake from Analyse and from the trainer  
    becomes a "find the better move" puzzle. Solved first time: back after 1, 3, 7, 16, 35 days.  
    Missed: back tomorrow. Equally good moves are accepted (checked by the engine).  
  - Opening drills: a family (Sicilian, Italian, ...) or your repertoire (star openings under  
    Rules). You play your side, the computer varies the book replies;  
    when you leave the book you see the book move and its idea.  
  - Endgame drills: 11 positions (basic mates, opposition, outside passed pawn,  
    queen against pawn, Lucena, Philidor, bishop and knight) against full-strength Stockfish.  
  - Your progress: which rules came back in your mistakes, last 30 days against the 30 before,  
    plus puzzle, drill and endgame results.  
- **Import from chess.com** (top of Analyse): your latest games by username,  
  5 to 50, by type (rapid, blitz, ...), optionally only losses, and "only new games"  
  (it remembers which games it analysed). After the analysis, "Train these mistakes now"  
  starts the new puzzles. Works in the downloaded file; the hosted page may not contact chess.com,  
  so there: download your games on chess.com (Games, Archive, Download) and open the .pgn file.  
- **Analyse**: paste PGN, enter your username, press Analyse. Each game gets an  
  evaluation graph with your critical moments marked; your mistakes go to the puzzles.  
- **Rules**: 238 rules and 67 openings, searchable.  
  The coach recognises 210 of the rules in your games (marked "auto"), the others are general advice.  
  For games with clock times (chess.com, lichess) it also looks at time trouble and moving too fast.

- **PGN in any notation**: games written with Dutch, German, Norwegian, Spanish, French, Polish  
  and other piece letters are recognised and converted. Export is always English PGN.  
- **Help**: the ? at the top explains the tab you are on. The steps to import chess.com games  
  also open by themselves the first time you visit Analyse.  
- **Attacked squares**: tap the yin-yang for your squares (grey), yours and his (grey and white),  
  only his, or none.

## Languages

English, Dutch, German, Norwegian and Spanish. The app starts in the language of the phone  
or browser; change it with the flag at the top. Moves on screen use the local piece letters.

The texts are in `src/lang/`, one set per language:  

- `xx.ui.json` - buttons, messages and live feedback (English text -> translation)  
- `xx.rules.txt` - number|title|advice, in the order of `rules.json`  
- `xx.openings.txt` - title and lines per opening, in the order of `openings.json`  

To correct a text: change it there and run `python build.py`. Write moves with English letters  
(Nf3), the app converts them. The build stops when a text is missing or when a move  
differs from the English one.

To add a language: add the three files, plus its name, piece letters, colors and piece names  
in `src/i18n.js` (LANGS, LETTERS, SIDES, FORMS).

## Android app

`android/build_apk.sh` builds `dist/ChessCoach.apk`; the packages it needs are at the top of that file.  
It makes a new signing key (`android/chesscoach.keystore` and `chesscoach.password`) when there is none.  
Keep those two files private and never put them in the repository. An app signed with  
another key can't update an installed one, it has to be removed first.

## The human-like opponent (Maia)

Maia networks are Leela (Lc0) networks trained on millions of human lichess games,  
one network per rating. They don't search: they predict the move a human of that rating  
would play, mistakes included. The trainer picks mostly the favourite move,  
sometimes another likely one, like a person would.  
Ratings are lichess ratings; chess.com is roughly 200 lower.

The single-file build contains Maia 1100, 1300, 1500, 1700 and 1900.  
On the hosted page you load a network once (maia-XXXX.pb.gz from  
github.com/CSSLab/maia-chess, folder maia_weights); it stays in that browser.

## Files

- `src/index.html` - layout and styles  
- `src/app.js` - trainer, setup editor, report, rules browser  
- `src/i18n.js`, `src/lang/` - languages and PGN notation  
- `make_langs.py`, `lang_keys.py` - check the translations and write `src/langs.json`  
- `src/coach.js` - verdicts, explanations and the first 54 rules  
- `src/detectors.js` - the other rules the coach recognises  
- `src/maia.js` - Maia network: weight loading, input planes, forward pass, move choice  
- `src/chess.js`, `src/stockfish.js` - libraries (chess.js 0.10.3, Stockfish.js 10.0.2, GPL)  
- `src/rules.json`, `src/openings.json`, `src/pieces.json` - data  
- `src/maia_policy.json`, `src/maia_convmap.json` - Lc0 move tables (from the Lc0 source)  
- `weights/` - Maia networks (GPL, from the maia-chess project)  
- `build.py` - writes `dist/Chess coach.html` (everything inline) and `dist/page/` (hosted version)  
- `test_rules.js`, `test_rules.json` - one position for every rule: `node test_rules.js`  
- `test_coach.js` - detector test positions: `node test_coach.js`  
- `e2e10.js` - the app in all languages (needs Playwright, and the APK built first)  

## Verdicts

Drop in winning chance for a move: 6% = inaccuracy, 12% = mistake.  
In the first 10 moves: 10% and 18%. Allowing a forced mate is always a mistake.  
Moves from a known opening line are "book moves".

## License

GNU General Public License, version 3 (see `LICENSE`). You may use, share and change it;  
whoever passes the app on, also passes on this source code. No warranty.  
Includes chess.js (BSD), Stockfish.js (GPL) and the Maia networks (GPL).

## Notes

- Downloads work in the single file; on the hosted page the browser may block them, use Copy there.  
- Saved points, puzzles, progress, repertoire and loaded Maia networks are stored in the browser.  
- In the browser console, `chessCoach.T` shows the trainer state (for debugging).
