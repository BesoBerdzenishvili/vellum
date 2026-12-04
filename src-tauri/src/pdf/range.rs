//! Byte-range reads for the viewer. pdf.js asks for exact slices of the file, so a request is either answered with
//! exactly those bytes or refused with a message. Nothing is clamped or cut short without saying so.
use crate::error::{AppError, AppResult};
use std::io::{ErrorKind, Read, Seek, SeekFrom};

/// Largest slice one call returns. Bigger requests are refused, not truncated.
pub const MAX_RANGE_BYTES: u64 = 64 * 1024 * 1024;

/// Read `length` bytes at `start` from a file of `size` bytes.
pub fn read_range_checked<R: Read + Seek>(f: &mut R, size: u64, start: u64, length: u64) -> AppResult<Vec<u8>> {
    if length > MAX_RANGE_BYTES {
        return Err(AppError::msg(format!("Cannot read {length} bytes at once (the limit is {MAX_RANGE_BYTES}). Ask for smaller pieces.")));
    }
    let end = start.checked_add(length).ok_or_else(|| AppError::msg("The requested range is too large."))?;
    if end > size {
        return Err(AppError::msg(format!("Requested bytes {start}..{end} but the file has {size} bytes. It may have changed since it was opened.")));
    }
    f.seek(SeekFrom::Start(start))?;
    let mut buf = vec![0u8; length as usize];
    f.read_exact(&mut buf).map_err(|e| {
        if e.kind() == ErrorKind::UnexpectedEof {
            AppError::msg(format!("The file ended before byte {end}. It may have been changed or truncated while open."))
        } else {
            AppError::from(e)
        }
    })?;
    Ok(buf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn data() -> Vec<u8> {
        (0..=255u8).cycle().take(1000).collect()
    }

    #[test]
    fn returns_exactly_the_requested_bytes() {
        let d = data();
        let mut c = Cursor::new(d.clone());
        assert_eq!(read_range_checked(&mut c, 1000, 10, 20).unwrap(), d[10..30]);
        assert_eq!(read_range_checked(&mut c, 1000, 0, 1000).unwrap(), d); // the whole file
        assert_eq!(read_range_checked(&mut c, 1000, 990, 10).unwrap(), d[990..]); // up to the last byte
    }

    #[test]
    fn repeated_and_out_of_order_reads_are_independent() {
        let d = data();
        let mut c = Cursor::new(d.clone());
        for (s, l) in [(500u64, 100u64), (0, 50), (500, 100), (900, 100), (3, 1)] {
            assert_eq!(read_range_checked(&mut c, 1000, s, l).unwrap(), d[s as usize..(s + l) as usize]);
        }
    }

    #[test]
    fn zero_length_is_empty_not_an_error() {
        let mut c = Cursor::new(data());
        assert!(read_range_checked(&mut c, 1000, 1000, 0).unwrap().is_empty());
    }

    #[test]
    fn past_the_end_is_an_error_not_a_short_read() {
        let mut c = Cursor::new(data());
        assert!(read_range_checked(&mut c, 1000, 990, 11).is_err());
        assert!(read_range_checked(&mut c, 1000, 1001, 0).is_err());
        assert!(read_range_checked(&mut c, 1000, 2000, 5).is_err());
        assert!(read_range_checked(&mut c, 1000, u64::MAX, 2).is_err());
    }

    #[test]
    fn file_shorter_than_its_recorded_size_is_an_error() {
        let mut c = Cursor::new(vec![0u8; 100]);
        let e = read_range_checked(&mut c, 1000, 50, 200).unwrap_err().to_string();
        assert!(e.contains("ended before"), "{e}");
    }

    #[test]
    fn oversized_requests_are_refused() {
        let mut c = Cursor::new(data());
        assert!(read_range_checked(&mut c, u64::MAX, 0, MAX_RANGE_BYTES + 1).is_err());
    }
}
