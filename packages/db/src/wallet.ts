import type pg from "pg";

import { moneyToPaise, paiseToMoney } from "./money.js";

interface WalletMutationInput {
  userId: string;
  amountPaise: number;
  type: "credit" | "debit";
  reason: "entry_fee" | "prize" | "refund" | "topup" | "manual_topup";
  referenceId?: string | null;
  metadata?: Record<string, unknown>;
}

async function getTableColumns(client: pg.PoolClient, tableName: string) {
  const result = await client.query<{ column_name: string }>(
    `
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
    `
    ,
    [tableName]
  );

  return new Set(result.rows.map((row) => row.column_name));
}

export async function mutateWalletBalance(
  client: pg.PoolClient,
  input: WalletMutationInput
) {
  if (input.amountPaise <= 0) {
    throw new Error("Wallet mutation amount must be greater than zero");
  }

  const userColumns = await getTableColumns(client, "users");
  const userSelect = userColumns.has("organization_id")
    ? "SELECT wallet_balance, organization_id FROM users WHERE id = $1 FOR UPDATE"
    : "SELECT wallet_balance FROM users WHERE id = $1 FOR UPDATE";
  const userResult = await client.query<{ wallet_balance: string; organization_id?: string }>(userSelect, [
    input.userId
  ]);

  if (userResult.rowCount !== 1) {
    throw new Error("User not found while mutating wallet");
  }

  const walletTransactionColumns = await getTableColumns(client, "wallet_transactions");
  const balanceBeforePaise = moneyToPaise(userResult.rows[0].wallet_balance);
  const nextBalancePaise =
    input.type === "credit"
      ? balanceBeforePaise + input.amountPaise
      : balanceBeforePaise - input.amountPaise;

  if (nextBalancePaise < 0) {
    const error = new Error("Insufficient wallet balance");
    error.name = "INSUFFICIENT_BALANCE";
    throw error;
  }

  const insertColumns = [
    "user_id",
    "type",
    "reason",
    "amount",
    "balance_before",
    "balance_after",
    "reference_id",
    "metadata"
  ];
  const insertValues = [
    input.userId,
    input.type,
    input.reason,
    paiseToMoney(input.amountPaise),
    paiseToMoney(balanceBeforePaise),
    paiseToMoney(nextBalancePaise),
    input.referenceId ?? null,
    JSON.stringify(input.metadata ?? {})
  ];

  if (walletTransactionColumns.has("organization_id")) {
    insertColumns.push("organization_id");
    insertValues.push(userResult.rows[0].organization_id ?? null);
  }

  await client.query(
    `
      INSERT INTO wallet_transactions (${insertColumns.join(", ")})
      VALUES (${insertColumns.map((column, index) => (column === "metadata" ? `$${index + 1}::jsonb` : `$${index + 1}`)).join(", ")})
    `,
    insertValues
  );

  await client.query("UPDATE users SET wallet_balance = $2, updated_at = NOW() WHERE id = $1", [
    input.userId,
    paiseToMoney(nextBalancePaise)
  ]);

  return {
    balanceBeforePaise,
    balanceAfterPaise: nextBalancePaise
  };
}
