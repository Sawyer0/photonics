const SPOKEN_DIGITS: Readonly<Record<string, string>> = {
  '+': 'plus',
  '0': 'zero',
  '1': 'one',
  '2': 'two',
  '3': 'three',
  '4': 'four',
  '5': 'five',
  '6': 'six',
  '7': 'seven',
  '8': 'eight',
  '9': 'nine',
};

const SPOKEN_PUNCTUATION: Readonly<Record<string, string>> = {
  '-': 'dash',
  '_': 'underscore',
  '.': 'dot',
  '/': 'slash',
  ' ': 'space',
};

/** Spells an E.164 number so TTS pronounces each digit. */
export function spellPhoneDigits(e164: string): string {
  return [...e164]
    .map((character) => SPOKEN_DIGITS[character] ?? character)
    .join(' ');
}

/**
 * Spells an alphanumeric identifier (BOL or seal number) for a critical
 * readback: digits become words, letters are separated, punctuation is named.
 */
export function spellReadback(value: string): string {
  return [...value.toUpperCase()]
    .map((character) =>
      SPOKEN_DIGITS[character]
      ?? SPOKEN_PUNCTUATION[character]
      ?? character)
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
