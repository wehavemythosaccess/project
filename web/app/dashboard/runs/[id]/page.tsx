import OrderFlow from "@/components/order/OrderFlow";
import { PageHead } from "@/components/dashboard/ui";
import "../../../landing.css";
import "../../order/order.css";

// One sourcing run on its own page, opened from Orders: its board, the live run and its order.
export default async function RunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <PageHead title="Sourcing run" note="The board of this run, its offers as they arrive and its order. The run goes on when you leave this page." />
      {/* .pro is the landing's light-page scope, as on /dashboard/order. */}
      <div className="pro order-demo">
        <OrderFlow key={id} runId={id} />
      </div>
    </>
  );
}
