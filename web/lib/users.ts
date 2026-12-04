import "server-only";
import { clerkClient } from "@clerk/nextjs/server";

// Names and emails of customers, from Clerk. Admin pages only.

export interface UserInfo {
  id: string;
  email: string;
  name: string;
  createdAt: number;
}

const toInfo = (u: { id: string; firstName: string | null; lastName: string | null; username: string | null; primaryEmailAddress?: { emailAddress: string } | null; createdAt: number }): UserInfo => {
  const email = u.primaryEmailAddress?.emailAddress ?? "";
  return { id: u.id, email, name: [u.firstName, u.lastName].filter(Boolean).join(" ") || u.username || email || u.id, createdAt: u.createdAt };
};

/** The newest users, at most `limit`. Empty when Clerk cannot be reached. */
export async function listUsers(limit = 200): Promise<UserInfo[]> {
  try {
    const { data } = await (await clerkClient()).users.getUserList({ limit, orderBy: "-created_at" });
    return data.map(toInfo);
  } catch (error) {
    console.warn("Clerk users not available", error);
    return [];
  }
}

/** Users by id; unknown or deleted ids are missing from the map. */
export async function usersById(ids: string[]): Promise<Map<string, UserInfo>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const out = new Map<string, UserInfo>();
  try {
    for (let i = 0; i < unique.length; i += 100) {
      const { data } = await (await clerkClient()).users.getUserList({ userId: unique.slice(i, i + 100), limit: 100 });
      for (const u of data) out.set(u.id, toInfo(u));
    }
  } catch (error) {
    console.warn("Clerk users not available", error);
  }
  return out;
}
