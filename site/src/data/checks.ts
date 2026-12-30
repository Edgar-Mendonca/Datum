// How each app is checked, for the "How the apps are checked" page. Written from each app's repository (CHANGELOG,
// docs/MEMORY.md, its verification report) at the hub's status review; update it at each review (status/).
// Plain facts only: what is checked, against what, and what is not checked yet. Never a claim of certification.
export type Check = { tests: string; checked: string[]; report?: string; notYet: string[] };
export const REVIEWED = "2026-12-21";

export const CHECKS: Record<string, Check> = {
  plan: {
    tests: "668 automated tests",
    checked: [
      "A real plan of over 800 tasks, rescheduled: start, finish, total float, late dates and critical match a desktop scheduler on every task, to the minute",
      "Hand-worked scheduling cases, date and calendar checks, and hostile files",
      "Speed measured at 100,000 tasks: scheduled in 0.12 s",
    ],
    notYet: ["Exported schedule files opened in the programs that receive them", "A frozen file format (for 1.0)"],
  },
  plot: {
    tests: "98 Rust and 465 Python tests",
    checked: [
      "Core statistics and fits compared with reference values from established statistics software and textbook data, kept in the tests",
      "Imports report every row they read or skip; fits report whether they converged",
    ],
    notYet: ["A validation report against published reference datasets (planned for 1.0)", "Reference checks for the newest analyses"],
  },
  atlas: {
    tests: "94 automated tests",
    checked: ["73 property values checked against manufacturers' datasheets", "A data audit removed values whose licence did not allow them"],
    notYet: ["Most values are drafts with document-level references; checking them against primary sources is the main open item"],
  },
  sim: {
    tests: "188 Rust and 27 Python tests",
    report: "A verification record for each stage, in the repository",
    checked: ["135 of 180 blocks checked against known answers", "The installed Windows app runs a smoke test at each release"],
    notYet: ["Checks for the remaining blocks", "A public benchmark suite (for 1.0)"],
  },
  calc: {
    tests: "154 automated tests",
    checked: [
      "An accuracy suite of 841 cases against independent references (functions and properties)",
      "53,700 calls with extreme arguments: no crash and no hang",
      "Each new calculation pack checked against a separate calculation",
    ],
    notYet: ["A validation report checking every pack against its published reference (for 1.0)"],
  },
  mesh: {
    tests: "196 automated tests",
    report: "Help › Verification in the app",
    checked: ["192 benchmark checks: classic textbook cases and standard finite-element benchmarks, with their reference values"],
    notYet: ["A real part run end to end and compared"],
  },
  pipe: {
    tests: "105 tests and 51 benchmarks",
    report: "A verification file with each release",
    checked: ["Every feature against hand calculations or exact solutions", "Thermowell worked examples match their published answers within 0.1%"],
    notYet: ["A comparison with real past stress models"],
  },
  schema: {
    tests: "263 automated tests",
    checked: [
      "Every build reads the 35 example files and the reference P&ID of the DEXPI exchange standard",
      "DEXPI 2.0 output checked against the standard's XML schema",
      "Its DXF reader checked line by line against an independent renderer",
      "Tested on real P&ID drawing sets",
    ],
    notYet: ["A 100-sheet project test", "A validation note for line hydraulics"],
  },
  layout: {
    tests: "79 automated tests",
    report: "A verification report (pipe lines handed to Datum Pipe and solved there)",
    checked: ["Routing, snapping and clash rules in the tests"],
    notYet: ["Catalogue dimensions checked against their sources", "A run on a real plant"],
  },
  flow: {
    tests: "101 tests and 85 verification checks",
    report: "A verification report in the app",
    checked: [
      "Benchmarks with values from the original papers: the lid-driven and heated cavities, flow past a cylinder, the Kovasznay flow",
      "Duct Nusselt numbers match published values to about four digits",
    ],
    notYet: ["Time-dependent flow, turbulence and 3D are not in the app yet, so not checked"],
  },
};
