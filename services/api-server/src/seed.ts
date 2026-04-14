import { pool } from "@quiz-app/db";

const demoUsers = [
  { email: "padmavathi.kilari@fissionlabs.com", name: "Quiz Admin", is_admin: true, balance: "500.00" },
  { email: "player.one@gmail.com", name: "Player One", is_admin: false, balance: "100.00" },
  { email: "player.two@gmail.com", name: "Player Two", is_admin: false, balance: "100.00" }
];

const defaultOrganizationId = process.env.DEFAULT_ORGANIZATION_ID ?? "6d0f6f11-4d7d-4d6c-9b9e-0f5f89c4f3a1";
const defaultCompanyId = process.env.DEFAULT_COMPANY_ID ?? "quick-quiz-arena";
const adminEmail = process.env.ADMIN_EMAIL ?? demoUsers[0].email;

async function getTableColumns(tableName: string) {
  const result = await pool.query<{ column_name: string }>(
    `
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
    `,
    [tableName]
  );

  return new Set(result.rows.map((row) => row.column_name));
}

function buildUpsertAssignments(columns: string[]) {
  return columns
    .map((column) => `${column} = EXCLUDED.${column}`)
    .concat("updated_at = NOW()")
    .join(",\n            ");
}

async function seed() {
  const [userColumns, contestColumns, questionColumns, organizationColumns, membershipColumns] =
    await Promise.all([
      getTableColumns("users"),
      getTableColumns("contests"),
      getTableColumns("questions"),
      getTableColumns("organizations"),
      getTableColumns("memberships")
    ]);

  if (organizationColumns.size > 0) {
    await pool.query(
      `
        INSERT INTO organizations (id, slug, name, admin_email, company_id, status, is_active)
        VALUES ($1, $2, $3, $4, $5, 'active', true)
        ON CONFLICT (id) DO UPDATE
        SET slug = EXCLUDED.slug,
            name = EXCLUDED.name,
            admin_email = EXCLUDED.admin_email,
            company_id = EXCLUDED.company_id,
            status = EXCLUDED.status,
            is_active = EXCLUDED.is_active,
            updated_at = NOW()
      `,
      [defaultOrganizationId, defaultCompanyId, "Quick Quiz Arena", adminEmail, defaultCompanyId]
    );
  }

  const insertedUsers = new Map<string, string>();

  for (const user of demoUsers) {
    const userInsertColumns = ["email", "name", "is_admin", "wallet_balance"];
    const userValues = [user.email, user.name, user.is_admin, user.balance];

    if (userColumns.has("organization_id")) {
      userInsertColumns.push("organization_id");
      userValues.push(defaultOrganizationId);
    }

    if (userColumns.has("role")) {
      userInsertColumns.push("role");
      userValues.push(user.is_admin ? "MAIN_ADMIN" : "USER");
    }

    if (userColumns.has("access_status")) {
      userInsertColumns.push("access_status");
      userValues.push("APPROVED");
    }

    if (userColumns.has("status")) {
      userInsertColumns.push("status");
      userValues.push("active");
    }

    const placeholders = userInsertColumns.map((_, index) => `$${index + 1}`).join(", ");
    await pool.query(
      `
        INSERT INTO users (${userInsertColumns.join(", ")})
        VALUES (${placeholders})
        ON CONFLICT (email) DO UPDATE
        SET ${buildUpsertAssignments(userInsertColumns.filter((column) => column !== "email"))}
        RETURNING id
      `,
      userValues
    );

    const result = await pool.query<{ id: string }>(
      `
        SELECT id
        FROM users
        WHERE email = $1
      `,
      [user.email]
    );

    insertedUsers.set(user.email, result.rows[0].id);
  }

  if (membershipColumns.size > 0) {
    const adminUserId = insertedUsers.get(demoUsers[0].email) ?? null;

    for (const user of demoUsers) {
      const userId = insertedUsers.get(user.email);
      if (!userId) {
        continue;
      }

      await pool.query(
        `
          INSERT INTO memberships (
            user_id,
            organization_id,
            role,
            employee_id,
            status,
            approved_by,
            approved_at
          )
          VALUES ($1, $2, $3, $4, 'approved', $5, NOW())
          ON CONFLICT (user_id, organization_id) DO UPDATE
          SET role = EXCLUDED.role,
              employee_id = EXCLUDED.employee_id,
              status = EXCLUDED.status,
              approved_by = EXCLUDED.approved_by,
              approved_at = EXCLUDED.approved_at,
              updated_at = NOW()
        `,
        [
          userId,
          defaultOrganizationId,
          user.is_admin ? "organization_admin" : "player",
          user.email,
          user.is_admin ? userId : adminUserId
        ]
      );
    }
  }

  const adminUserId = insertedUsers.get(demoUsers[0].email) ?? null;
  const existingContest = await pool.query<{ id: string }>(
    "SELECT id FROM contests WHERE title = 'General Knowledge Sprint' LIMIT 1"
  );

  let contestId = existingContest.rows[0]?.id;

  if (!contestId) {
    const contestInsertColumns = ["title", "status", "entry_fee", "max_members", "starts_at", "prize_rule"];
    const contestValues = ["General Knowledge Sprint", "draft", "10.00", 100, null, "all_correct"];

    contestInsertColumns[4] = "starts_at";
    contestValues[4] = null;

    if (contestColumns.has("created_by")) {
      contestInsertColumns.push("created_by");
      contestValues.push(adminUserId);
    }

    if (contestColumns.has("organization_id")) {
      contestInsertColumns.push("organization_id");
      contestValues.push(defaultOrganizationId);
    }

    if (contestColumns.has("lifecycle_status")) {
      contestInsertColumns.push("lifecycle_status");
      contestValues.push("PENDING");
    }

    const placeholders = contestInsertColumns.map((_, index) => {
      if (contestInsertColumns[index] === "starts_at") {
        return "NOW() + INTERVAL '30 minutes'";
      }

      return `$${contestValues.slice(0, index + 1).filter((value) => value !== null).length}`;
    });

    const filteredContestValues = contestValues.filter((value) => value !== null);
    contestId = (
      await pool.query<{ id: string }>(
        `
          INSERT INTO contests (${contestInsertColumns.join(", ")})
          VALUES (${placeholders.join(", ")})
          RETURNING id
        `,
        filteredContestValues
      )
    ).rows[0].id;
  }

  const existingQuestions = await pool.query<{ count: string }>(
    "SELECT COUNT(*)::text AS count FROM questions WHERE contest_id = $1",
    [contestId]
  );

  if (Number(existingQuestions.rows[0].count) === 0) {
    const questionColumnsList = [
      "contest_id",
      "seq",
      "body",
      "option_a",
      "option_b",
      "option_c",
      "option_d",
      "correct_option",
      "time_limit_sec"
    ];
    const questionValues = [contestId];

    if (questionColumns.has("organization_id")) {
      questionColumnsList.push("organization_id");
      questionValues.push(defaultOrganizationId);
    }

    await pool.query(
      `
        INSERT INTO questions (${questionColumnsList.join(", ")})
        VALUES
          (${questionColumns.has("organization_id") ? "$1, 1, 'What is the capital of India?', 'Mumbai', 'New Delhi', 'Chennai', 'Kolkata', 'b', 15, $2" : "$1, 1, 'What is the capital of India?', 'Mumbai', 'New Delhi', 'Chennai', 'Kolkata', 'b', 15"}),
          (${questionColumns.has("organization_id") ? "$1, 2, 'Which planet is known as the Red Planet?', 'Venus', 'Saturn', 'Mars', 'Mercury', 'c', 15, $2" : "$1, 2, 'Which planet is known as the Red Planet?', 'Venus', 'Saturn', 'Mars', 'Mercury', 'c', 15"}),
          (${questionColumns.has("organization_id") ? "$1, 3, 'How many minutes are in one hour?', '45', '50', '55', '60', 'd', 15, $2" : "$1, 3, 'How many minutes are in one hour?', '45', '50', '55', '60', 'd', 15"})
      `,
      questionValues
    );
  }

  console.log("Seed completed");
  await pool.end();
}

seed().catch((error) => {
  console.error("Seed failed", error);
  process.exitCode = 1;
});
