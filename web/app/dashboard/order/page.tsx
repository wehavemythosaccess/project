import OrderFlow from "@/components/order/OrderFlow";
import { PageHead } from "@/components/dashboard/ui";
import "../../landing.css";
import "./order.css";

export default function NewOrder() {
  return (
    <>
      <PageHead
        title="New order"
        note="Upload a board, watch the offers arrive and order it. This is the real flow: offers come from the sourcing backend and the order is recorded."
      />
      {/* .pro is the landing's light-page scope; the Demo's styles in landing.css depend on it.
          No #demo wrapper: that id pins the demo while the landing page scrolls. */}
      <div className="pro order-demo">
        <OrderFlow />
      </div>
    </>
  );
}
