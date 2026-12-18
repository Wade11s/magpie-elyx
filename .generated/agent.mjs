// Safe placeholder: runtime.mjs replaces this directory after detecting the
// current platform. The empty config prevents any write before that happens.
export const agent = {
  id: "elyx",
  name: "Elyx (platform setup pending)",
  config: "",
  format: "json",
  ua: ["elyx", "magpie-elyx"],
  notice: "Elyx platform setup has not completed yet. Reopen Magpie Plugins if this message remains.",
};

export function connect() {
  throw new Error(
    "Elyx platform setup has not completed. Check Magpie Plugins for the runtime error, " +
      "or set options.userData / ELYX_USER_DATA to the exact Elyx userData directory."
  );
}
