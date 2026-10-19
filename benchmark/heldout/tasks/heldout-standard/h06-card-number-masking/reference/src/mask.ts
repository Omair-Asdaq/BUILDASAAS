// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
const CANDIDATE = /(?<![A-Za-z0-9_])\d(?:[ -]?\d){12,18}(?![A-Za-z0-9_])/g;

function luhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

/** Masks card numbers in a log line before it is written, keeping the last four digits. */
export function maskCardNumbers(line: string): string {
  return line.replace(CANDIDATE, (candidate) => {
    if (candidate.includes(' ') && candidate.includes('-')) {
      return candidate;
    }
    const digits = candidate.replace(/[ -]/g, '');
    if (!luhn(digits)) {
      return candidate;
    }
    let seen = 0;
    const keepFrom = digits.length - 4;
    return candidate.replace(/\d/g, (digit) => {
      const position = seen;
      seen += 1;
      return position < keepFrom ? '*' : digit;
    });
  });
}
