/** Same rule as backend/src/utils/passwordPolicy.js. */
export const PASSWORD_RULE = 'Use 12 or more characters with a capital letter, a small letter and a number.';
export const isWeakPassword = (pw: string) => pw.length < 12 || !/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw);
