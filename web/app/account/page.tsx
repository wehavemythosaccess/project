import { redirect } from "next/navigation";

// The account moved into the workspace.
export default function AccountPage() {
  redirect("/dashboard/account");
}
