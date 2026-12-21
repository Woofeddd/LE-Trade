// LocalExile character names allow letters and digits from any language (char.IsLetterOrDigit in the game's
// AccountService.ValidName), not just ASCII. Keep spaces and the two punctuation marks the site already accepted for
// simulated profiles. Slashes and other path/URL syntax stay rejected.
export const PROFILE_NAME_RE = /^[\p{L}\p{N}_\- ]{1,32}$/u

export const isProfileName = (name: string): boolean => PROFILE_NAME_RE.test(name)
