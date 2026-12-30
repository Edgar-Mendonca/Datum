// The kinds of work, for the app filter on the homepage (the same apps can be found by search too).
export const GROUPS: [string, string][] = [["projects", "Projects"], ["data", "Data and science"], ["sim", "Simulation"], ["plant", "Plant and piping"]];
export const GROUP_OF: Record<string, string> = {
  plan: "projects", plot: "data", atlas: "data", calc: "data", sim: "sim", mesh: "sim", flow: "sim", schema: "plant", layout: "plant", pipe: "plant",
};
export const groupName = (id: string) => GROUPS.find(g => g[0] === (GROUP_OF[id] ?? ""))?.[1] ?? "";
