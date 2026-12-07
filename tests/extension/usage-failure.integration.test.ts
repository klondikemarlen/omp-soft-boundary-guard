import { expect, test } from "bun:test";

import { context, external, guard } from "./test-support.ts";

test("when local usage storage is unavailable, an external PR update still requires consent", async () => {
  // Arrange
  const previousStateHome = process.env.XDG_STATE_HOME;
  const previousUsage = process.env.OMP_SOFT_BOUNDARY_USAGE;
  process.env.XDG_STATE_HOME = import.meta.path; // A regular file cannot contain the usage database.
  process.env.OMP_SOFT_BOUNDARY_USAGE = "1";

  try {
    const instance = guard({ measureUsage: true });
    const update = { toolName: "github", input: { op: "pr_update", pr: `https://github.com/${external}/pull/7`, title: "Revised title" } };

    // Act
    const result = await instance.handler(update, context(import.meta.dir));

    // Assert
    expect(result).toMatchObject({ block: true, reason: expect.stringContaining(external) });
  } finally {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    if (previousUsage === undefined) delete process.env.OMP_SOFT_BOUNDARY_USAGE;
    else process.env.OMP_SOFT_BOUNDARY_USAGE = previousUsage;
  }
});
