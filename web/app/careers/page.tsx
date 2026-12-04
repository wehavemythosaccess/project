import SiteFooter from "@/components/SiteFooter";
import SiteHeader from "@/components/SiteHeader";
import ApplyForm from "./ApplyForm";
import "../landing.css";
import "../about/about.css";
import "./careers.css";

export const metadata = { title: "Sourcery · Careers" };

export default function CareersPage() {
  return (
    <>
      <SiteHeader standalone />

      <main id="top" className="pro about careers">
        <section className="pro-section about-intro">
          <p className="eyebrow">Careers</p>
          <h2>Build with us.</h2>
          <p className="lead">
            We are a small team that ships fast. Show us what you have built and send your CV.
          </p>
          <ApplyForm />
        </section>

        <section className="band closing">
          <SiteFooter top="top" />
        </section>
      </main>
    </>
  );
}
