//! Text-to-speech: engines (built-in Piper, OpenAI-compatible HTTP) and an on-disk audio cache.
//!
//! Cache layout:  <app data>/tts-cache/<doc key>/<chunk key>.wav
//! Chunk key = sha256(engine id + voice + text). Playback speed is applied in the player,
//! never baked into audio, so one cache serves every speed.
pub mod cache;
pub mod engine;
pub mod espeak_data;
pub mod piper_native;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Voice {
    pub id: String,
    pub label: String,
}

/// Chunks shorter than this are merged with the next sentence: a 2-word synthesis sounds clipped and costs a call.
const MIN_CHARS: usize = 40;

const ABBREVIATIONS: &[&str] = &[
    "dr", "mr", "mrs", "ms", "prof", "sr", "jr", "st", "vs", "fig", "figs", "eq", "eqs", "no", "nos", "vol", "vols",
    "pp", "p", "ch", "sec", "cf", "al", "inc", "ltd", "co", "corp", "approx", "dept", "est", "e.g", "i.e", "a.m", "p.m",
    "u.s", "u.k", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
];

fn is_terminator(c: char) -> bool {
    matches!(c, '.' | '!' | '?' | '…' | '。' | '！' | '？')
}
fn is_cjk_terminator(c: char) -> bool {
    matches!(c, '。' | '！' | '？')
}
fn is_closer(c: char) -> bool {
    matches!(c, '"' | '\'' | '”' | '’' | ')' | ']' | '»' | '」' | '』')
}
fn ends_sentence(line: &str) -> bool {
    let t = line.trim_end_matches(|c: char| is_closer(c) || c.is_whitespace());
    t.chars().last().map_or(false, is_terminator)
}

/// PDF text arrives hard-wrapped, one `\n` per visual line. Rebuild paragraphs: a line break inside a sentence is just a
/// space (and a hyphenated word is re-joined); a blank line, or a short unpunctuated line followed by a capital
/// (a heading), starts a new paragraph so headings are read as their own unit.
fn paragraphs(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut cur = String::new();
    let mut prev_blank = true;
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            prev_blank = true;
            continue;
        }
        if !cur.is_empty() {
            let first = line.chars().next().unwrap();
            let last = cur.chars().last().unwrap();
            let heading_break = cur.chars().count() < 35
                && !ends_sentence(&cur)
                && !matches!(last, ',' | ';' | ':' | '-')
                && (first.is_uppercase() || first.is_ascii_digit());
            if heading_break {
                out.push(std::mem::take(&mut cur));
            } else if last == '-' && cur.chars().rev().nth(1).map_or(false, |c| c.is_alphabetic()) && first.is_lowercase() {
                cur.pop(); // "exam-\nple" -> "example"
            } else {
                cur.push(' ');
            }
        }
        cur.push_str(line);
        prev_blank = false;
    }
    let _ = prev_blank;
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Cut one paragraph into sentences. A full stop is not a boundary after an abbreviation ("Dr.", "e.g."), an initial
/// ("J. Smith"), a list number at the start ("1."), or when the next word starts in lower case.
fn sentences(par: &str) -> Vec<String> {
    let ch: Vec<char> = par.chars().collect();
    let mut out = vec![];
    let mut start = 0usize;
    let mut i = 0usize;
    while i < ch.len() {
        let c = ch[i];
        if !is_terminator(c) {
            i += 1;
            continue;
        }
        let mut j = i + 1;
        while j < ch.len() && (is_terminator(ch[j]) || is_closer(ch[j])) {
            j += 1;
        }
        let cjk = is_cjk_terminator(c);
        let at_end = j >= ch.len();
        let space_after = !at_end && ch[j].is_whitespace();
        let mut boundary = at_end || cjk || space_after;
        if boundary && !at_end && !cjk {
            let next = ch[j..].iter().find(|c| !c.is_whitespace() && !matches!(c, '"' | '“' | '(' | '[' | '\''));
            if next.map_or(false, |n| n.is_lowercase()) {
                boundary = false;
            }
        }
        if boundary && c == '.' && j == i + 1 && !at_end {
            let mut w = i;
            while w > start && !ch[w - 1].is_whitespace() {
                w -= 1;
            }
            let word: String = ch[w..i].iter().collect::<String>().trim_start_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
            let initial = word.chars().count() == 1 && ch[w..i].iter().any(|c| c.is_uppercase());
            let list_marker = w == start && !word.is_empty() && word.chars().all(|c| c.is_ascii_digit());
            if initial || list_marker || ABBREVIATIONS.contains(&word.as_str()) {
                boundary = false;
            }
        }
        if boundary {
            let piece: String = ch[start..j].iter().collect();
            let piece = piece.trim().to_string();
            if !piece.is_empty() {
                out.push(piece);
            }
            start = j;
        }
        i = j;
    }
    let tail: String = ch[start..].iter().collect();
    if !tail.trim().is_empty() {
        out.push(tail.trim().to_string());
    }
    out
}

/// Break an over-long sentence at the most natural place before `max` chars: after ; : — first, then a comma, then a
/// space. The punctuation stays on the piece so the voice reads it with "more to come" intonation. Never mid-word
/// unless there is no space at all (CJK, URLs).
fn split_long(s: &str, max: usize) -> Vec<String> {
    let mut ch: Vec<char> = s.chars().collect();
    let mut out = vec![];
    while ch.len() > max {
        let lo = max / 2;
        let pick = |set: &[char], from: usize| (from..max).rev().find(|&k| set.contains(&ch[k]));
        let cut = pick(&[';', ':', '—', '；', '：'], lo)
            .or_else(|| pick(&[',', '，', '、'], lo))
            .map(|k| k + 1)
            .or_else(|| (max / 3..max).rev().find(|&k| ch[k].is_whitespace()))
            .unwrap_or(max);
        let head: String = ch[..cut].iter().collect();
        let head = head.trim().to_string();
        if !head.is_empty() {
            out.push(head);
        }
        ch.drain(..cut);
        while ch.first().map_or(false, |c| c.is_whitespace()) {
            ch.remove(0);
        }
    }
    let tail: String = ch.iter().collect();
    if !tail.trim().is_empty() {
        out.push(tail.trim().to_string());
    }
    out
}

/// Split text into speakable chunks. Each chunk is a whole sentence whenever it fits in `max_chars` (so the voice
/// gets the right ending intonation); over-long sentences are cut at clause boundaries; very short sentences are
/// merged with their neighbour.
pub fn split_for_speech(text: &str, max_chars: usize) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for par in paragraphs(text) {
        let mut pieces: Vec<String> = vec![];
        for s in sentences(&par) {
            pieces.push(s);
        }
        // merge short sentences forward (within the paragraph)
        let mut merged: Vec<String> = vec![];
        let mut pending = String::new();
        for p in pieces {
            let cand = if pending.is_empty() { p.clone() } else { format!("{pending} {p}") };
            if cand.chars().count() > max_chars && !pending.is_empty() {
                merged.push(std::mem::take(&mut pending));
                pending = p;
            } else {
                pending = cand;
            }
            if pending.chars().count() >= MIN_CHARS {
                merged.push(std::mem::take(&mut pending));
            }
        }
        if !pending.is_empty() {
            match merged.last_mut() {
                Some(last) if last.chars().count() + 1 + pending.chars().count() <= max_chars => {
                    last.push(' ');
                    last.push_str(&pending);
                }
                _ => merged.push(pending),
            }
        }
        for m in merged {
            if m.chars().count() > max_chars {
                out.extend(split_long(&m, max_chars));
            } else {
                out.push(m);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_into_sentences() {
        let t = "This is the first sentence of the document. Here is a second one that is long enough! And a third one, which is also fine?";
        let parts = split_for_speech(t, 300);
        // the short middle sentence is merged with the next one; no sentence is ever cut in the middle
        assert_eq!(parts.len(), 2, "{parts:?}");
        assert!(parts.iter().all(|p| ends_sentence(p)));
        assert_eq!(parts.join(" "), t);
    }

    #[test]
    fn hard_wrapped_lines_do_not_split_sentences() {
        let t = "The committee reviewed the proposal and decided that the\nbudget should be revised before the next meeting of the\nboard, which takes place in May.";
        let parts = split_for_speech(t, 300);
        assert_eq!(parts.len(), 1, "{parts:?}");
        assert!(parts[0].starts_with("The committee") && parts[0].ends_with("in May."));
    }

    #[test]
    fn abbreviations_decimals_and_initials_are_not_boundaries() {
        let t = "Dr. J. Smith measured 3.5 mg of the compound, e.g. the first batch, in Fig. 2 of the report.";
        assert_eq!(split_for_speech(t, 300), vec![t.to_string()]);
    }

    #[test]
    fn rejoins_hyphenated_words_and_splits_headings() {
        let parts = split_for_speech("Introduction\nThis is an exam-\nple of a long enough sentence for testing.", 300);
        assert_eq!(parts[0], "Introduction");
        assert_eq!(parts[1], "This is an example of a long enough sentence for testing.");
    }

    #[test]
    fn long_sentence_breaks_at_clauses_not_mid_word() {
        let clause = "the quick brown fox jumps over the lazy dog";
        let t = format!("{clause}, {clause}, {clause}, {clause}, {clause}, {clause}, {clause}.");
        let parts = split_for_speech(&t, 120);
        assert!(parts.len() > 1);
        for p in &parts[..parts.len() - 1] {
            assert!(p.ends_with(','), "{p}");
            assert!(p.chars().count() <= 120);
        }
        assert_eq!(parts.join(" "), t);
    }

    #[test]
    fn no_spaces_falls_back_to_hard_cut() {
        let t = "x".repeat(700);
        let parts = split_for_speech(&t, 300);
        assert_eq!(parts.iter().map(|p| p.len()).sum::<usize>(), 700);
        assert!(parts.iter().all(|p| p.len() <= 300));
    }
}
