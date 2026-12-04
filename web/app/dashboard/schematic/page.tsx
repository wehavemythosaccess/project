import { PageHead } from "@/components/dashboard/ui";
import "../../landing.css";
import "../order/order.css";
import "./schematic.css";
import SchematicWithChat from "./SchematicWithChat";

export default function Schematic() {
  return (
    <>
      <PageHead
        title="Schematic"
        note="Upload a KiCad schematic, see which parts have a part number, and source them. Find the parts without one in a chat. The upload, its chats and its run are stored with your account."
      />
      {/* The order page's frame (.pro .order-demo, see ../order/page.tsx), laid out in two columns here. */}
      <div className="pro order-demo sch-page">
        <SchematicWithChat />
      </div>
    </>
  );
}
