/**
 * Frontend password strength validation utility
 * Should match backend validation rules
 */

export interface PasswordValidationResult {
  isValid: boolean;
  errors: string[];
}

/** True iff c is an ASCII punctuation char（与 Rust char::is_ascii_punctuation 同定义）。改定义必须两处同步。 */
const isAsciiPunctuation = (c: string): boolean => {
  const code = c.charCodeAt(0);
  return (
    (code >= 0x21 && code <= 0x2f) || // ! " # $ % & ' ( ) * + , - . /
    (code >= 0x3a && code <= 0x40) || // : ; < = > ? @
    (code >= 0x5b && code <= 0x60) || // [ \ ] ^ _ 和反引号
    (code >= 0x7b && code <= 0x7e)   // { | } ~
  );
};

export const validatePasswordStrength = (password: string): PasswordValidationResult => {
  const errors: string[] = [];

  // Check minimum length
  if (password.length < 8) {
    errors.push('passwordMinLength');
  }

  // Check for at least one letter
  if (!/[a-zA-Z]/.test(password)) {
    errors.push('passwordRequireLetter');
  }

  // Check for at least one number
  if (!/\d/.test(password)) {
    errors.push('passwordRequireNumber');
  }

  // Check for at least one special character (full ASCII punctuation)
  if (!Array.from(password).some(isAsciiPunctuation)) {
    errors.push('passwordRequireSpecial');
  }

  return {
    isValid: errors.length === 0,
    errors,
  };
};
