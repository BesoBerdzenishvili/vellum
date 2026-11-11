# Design

Swiss modernism with a technical edge.
- One grotesque (Hanken Grotesk) plus Geist Mono for numbers only. Scale 11/12/13/15/20/28, one 72px wordmark.
- 4px spacing unit, 2px radius, hairline rules, one signal colour (`--accent`).
- Technical touches, used once each: page registration marks, the sliding mode switch with a signal line while the assistant works, the page ruler.
- **Light:** cool paper grey. **Dark:** dark grey (`#2a2d33`), soft white text, never black. White pages are dimmed with `--page-filter`; the night-reading invert is optional.
- All colours live in `src/styles/tokens.css`. Both themes must pass contrast checks; keep visible focus rings; respect reduced motion.
- Copy: sentence case, plain verbs, same name for an action everywhere.
