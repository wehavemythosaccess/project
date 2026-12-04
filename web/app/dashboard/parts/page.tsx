import PartsChat from "@/components/PartsChat";
import { PageHead } from "@/components/dashboard/ui";
import "./parts.css";

export default function PartsPage() {
  return (
    <div className="page">
      <PageHead
        title="Part selection"
        note="Tell the assistant what your board needs. It proposes concrete parts; you pick them and order the BOM."
      />
      <PartsChat />
    </div>
  );
}
