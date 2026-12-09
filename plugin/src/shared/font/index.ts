// The font stacks every desktop picture names. A picture is drawn by the desktop as a plain image,
// which refuses an Svg that embeds a font (Claude Code 2.1.337+), so nothing here is embedded:
// Tajawal and Aref Ruqaa are used when the person has them installed (SIL OFL), and each stack
// falls back to an Arabic-friendly system font on macOS, Windows and Linux.

export const TAJAWAL_FAMILY = 'Tajawal, "Geeza Pro", "Segoe UI", "Noto Sans Arabic", "DejaVu Sans", sans-serif'

export const AREF_RUQAA_FAMILY = '"Aref Ruqaa", "Diwan Thuluth", "Traditional Arabic", "Noto Naskh Arabic", serif'
