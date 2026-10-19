// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export const COMMON_PASSWORDS: readonly string[] = [
  'password1234',
  'qwerty123456',
  '123456789012',
  'letmein12345',
  'iloveyou1234',
];

function containsName(password: string, name: string): boolean {
  return name.length >= 3 && password.toLowerCase().includes(name.toLowerCase());
}

export function checkPassword(password: string, context: { username: string; email: string }): string[] {
  const points = [...password];
  const violations: string[] = [];
  if (points.length < 12) {
    violations.push('too-short');
  }
  if (points.length > 128) {
    violations.push('too-long');
  }
  const classes = [
    points.some((ch) => ch >= 'a' && ch <= 'z'),
    points.some((ch) => ch >= 'A' && ch <= 'Z'),
    points.some((ch) => ch >= '0' && ch <= '9'),
    points.some((ch) => !/^[a-zA-Z0-9]$/.test(ch)),
  ].filter(Boolean).length;
  if (classes < 3) {
    violations.push('needs-three-classes');
  }
  if (containsName(password, context.username)) {
    violations.push('contains-username');
  }
  const emailName = context.email.split('@')[0] ?? '';
  if (containsName(password, emailName)) {
    violations.push('contains-email-name');
  }
  let run = 1;
  for (let index = 1; index < points.length; index += 1) {
    run = points[index] === points[index - 1] ? run + 1 : 1;
    if (run >= 4) {
      violations.push('repeated-character');
      break;
    }
  }
  if (COMMON_PASSWORDS.includes(password.toLowerCase())) {
    violations.push('common');
  }
  return violations;
}
