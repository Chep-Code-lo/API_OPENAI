import { randomBytes } from "node:crypto";
import { prisma } from "./index.js";

// Explicit administrator CLI only. Never called by an HTTP request or server startup.
const email = process.env.OWNER_EMAIL?.trim().toLowerCase();
try {
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw new Error("Set OWNER_EMAIL to provision the first Owner.");
  const owners = await prisma.user.findMany({
    where: { role: "OWNER" },
    select: { id: true, email: true },
  });
  if (owners.length)
    throw new Error(
      "Owner already exists. Configure MANAGEMENT_OWNER_ID; existing ownership is preserved.",
    );
  const owner = await prisma.$transaction(async (tx) => {
    // A transaction-scoped lock prevents simultaneous CLI invocations creating two Owners.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(760089)`;
    if (await tx.user.count({ where: { role: "OWNER" } }))
      throw new Error("Owner already exists.");
    return tx.user.create({
      data: {
        email,
        name: process.env.OWNER_NAME?.trim() || "Owner",
        role: "OWNER",
        passwordHash: "external-auth-only:" + randomBytes(64).toString("hex"),
      },
      select: { id: true },
    });
  });
  console.info("Created external-auth Owner. MANAGEMENT_OWNER_ID=" + owner.id);
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Owner provisioning failed.",
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
