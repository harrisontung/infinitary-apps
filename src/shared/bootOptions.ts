/**
 * How a setup from another computer starts the copy it sent there
 * (docs/first-launch.md, "Setting it up from here"): with this option
 * `start-at-boot` first reads that computer's managed policy, and where it
 * lets no other computer control a first mate there it sets nothing up and
 * ends with this code, since the window that asked could never connect.
 */
// i18n-exempt: a command's option, read by a program
export const BOOT_FOR_WINDOW = "--for-window";
export const BOOT_CLOSED_EXIT = 77;
