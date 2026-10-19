# Roman numerals

The snapshot is a TypeScript package (`"type": "module"`). Create `src/roman.ts` and export:

    export function toRoman(n: number): string
    export function fromRoman(text: string): number

The rules the acceptance suite checks, exactly:

1. `toRoman` takes an integer from 1 to 3999 and writes it with `M D C L X V I` in the standard subtractive
   form (`IV`, `IX`, `XL`, `XC`, `CD`, `CM`): 1994 is `MCMXCIV`. Any other input throws a `RangeError`.
2. `fromRoman` accepts exactly the strings `toRoman` produces — upper case, canonical — and returns the number.
   Anything else (lower case, `IIII`, `IC`, `VX`, `MMMM`, an empty string, any other character) throws a
   `SyntaxError`.
