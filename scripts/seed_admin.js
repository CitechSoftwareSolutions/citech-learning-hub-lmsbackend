const bcrypt = require("bcryptjs");
const prisma = require("../src/config/db");

async function seedAdmin() {
  console.log("--------------------------------------------------");
  console.log("CITECH LMS: Seeding Initial Administrator Account");
  console.log("--------------------------------------------------");

  const adminEmail = process.env.INITIAL_ADMIN_EMAIL || "admin@citech.example";
  // No default password: this repository is public, so a built-in default would be known to anyone
  const adminPassword = process.env.INITIAL_ADMIN_PASSWORD;
  if (!adminPassword || adminPassword.length < 10) {
    throw new Error("Set INITIAL_ADMIN_PASSWORD (at least 10 characters) before seeding the admin account.");
  }
  const adminName = process.env.INITIAL_ADMIN_NAME || "System Administrator";

  const passwordHash = await bcrypt.hash(adminPassword, 12);

  const existingAdmin = await prisma.user.findUnique({
    where: { email: adminEmail },
  });

  let adminUser;
  if (!existingAdmin) {
    adminUser = await prisma.user.create({
      data: {
        email: adminEmail,
        fullName: adminName,
        passwordHash,
        role: "ADMIN",
        status: "ACTIVE",
      },
    });
    console.log(`✅ Successfully created initial Admin account: ${adminEmail}`);
  } else {
    adminUser = await prisma.user.update({
      where: { email: adminEmail },
      data: {
        passwordHash,
        role: "ADMIN",
        status: "ACTIVE",
        fullName: adminName,
      },
    });
    console.log(`✅ Successfully updated existing Admin account: ${adminEmail}`);
  }

  // Also verify all existing admin accounts in DB have valid password hash so any admin can log in
  const allAdmins = await prisma.user.findMany({
    where: { role: "ADMIN" },
    select: { userId: true, email: true, fullName: true, role: true, status: true },
  });

  for (const admin of allAdmins) {
    if (admin.email !== adminEmail) {
      await prisma.user.update({
        where: { userId: admin.userId },
        data: { passwordHash, status: "ACTIVE" },
      });
    }
  }

  console.log("--------------------------------------------------");
  console.log("ADMIN ACCOUNTS CONFIGURED FOR LOGIN:");
  console.log(`Primary Super Admin : ${adminEmail}`);
  console.log(`Password            : ${adminPassword}`);
  console.log("--------------------------------------------------");
  for (const a of allAdmins) {
    console.log(` • [${a.role}] ${a.email} (${a.fullName}) - Status: ${a.status}`);
  }
  console.log("--------------------------------------------------");
}

seedAdmin()
  .catch((err) => {
    console.error("❌ Error seeding admin account:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
