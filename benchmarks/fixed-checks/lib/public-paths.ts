const START: string = String.raw`(?:^|[\s=:,;|&<>(\[{]|(?<![^\s=:,;|&<>(\[{"'\`\\])["'\`]|file:\/\/|(?:^|\s)-[A-Za-z]+)`;
const HOME = new RegExp(String.raw`${START}(?:\/var|\/export)?\/home\/[^\s\/]`);
const USERS = new RegExp(
  String.raw`(?:${START}(?:(?:\/mnt)?\/[A-Za-z])?|\/Volumes\/[^\/]+)\/Users\/[^\s\/]`,
);
const WINDOWS = /[A-Za-z]:[\\/]+Users(?:[\\/]+|$)/i;

export function hasPrivatePath(value: string): boolean {
  return WINDOWS.test(value) || HOME.test(value) || USERS.test(value);
}
