# Transcript: MVP Idea for Hardware Procurement

**Source:** New_Recording_12.m4a (approx. 3:15 min, originally in German with English terms)
**Transcribed:** 2026-12-03, automatically (Whisper), cleaned up by hand, and translated into English

## Context

- **Keenable** (https://keenable.ai): an independent web search service for AI agents. Its **Time Machine** product runs point-in-time searches over historical snapshots of web pages (early access). In the transcript it is used to estimate supply chain risk and to compute our own index.
- **Creem** (https://www.creem.io): a payments platform and merchant of record that handles payments, taxes, invoices and chargebacks. It was added afterwards as the payment layer behind the "order everything with one click" button.
- **Mouser**: an electronics component distributor, used here for reordering via **DHL Express**.

## Notes on the transcript

- Translated from German. Phrases the speaker said in English are in *italics*.
- **[?]** marks passages that were hard to make out in the audio.
- "(via Creem)" was added afterwards and was not said in the recording.

---

## Transcript

**[0:00]** So, MVP. We need to [?] define the MVP. Do we do the robot thing or do we do the …?

**[0:08]** The MVP: you can upload a Gerber file or a CAD library of parts (PCBs, 3D prints, robot arms and so on, drivers [?], motors, everything). In the 3D animation, the parts that need to be ordered are first shown slightly *opaque*. Then, step by step, the table below fills up with the ordered components, along with price and delivery date. And finally there is a button at the bottom that lets you order and pay for everything in the whole project with one click (via Creem), motors and all.

**[0:46]** The second step is that you can do a kind of risk assessment between *"I want it cheap"* [?] and *"I want it fast"*. In other words: I have time, or it costs more. It can work like Skyscanner, where you have *cheapest, best, fastest*.

**[1:01]** In the next step, we could use something like a Keenable analysis, or the Keenable Time Machine. With the Keenable Time Machine we could then also estimate the *supply chain risk* of all the components. I think *supply chain risk* is also a very good *selling point*. With all these robotics projects it's now very often the case that software is soft: *what keeps us awake at night is the hardware side of things*. Some hardware part stops being available, and suddenly nothing works anymore.

**[1:30]** Additional *features*: you can see right away where the parts come from. We do a bit of *gambling* on how big our margin is and how sure we can be that things arrive on the right day. Money back if it doesn't arrive on the right day. All of that is based on our own index, which we compute ourselves with the Keenable Time Machine.

**[1:51]** It also creates a kind of *network effect*. The more people use the product, the more data we have on what *actually* gets delivered and how, and how the supply chain works. Then we can basically optimize globally. We can also sell the data to *suppliers* and tell them where they should open locations so they would be cheaper and could deliver faster.

**[2:11]** We can also add a *view* where, after ordering, you see all components centrally in one list and whether they are all *on track* or not. That way you can already estimate whether everything will work out. If we identify a *supply chain risk*, we can directly suggest alternative products that are easier to integrate. And, though that is very much *down the line*: we can basically *update* the model and the PCB with the new component.

**[2:42]** Once you're big enough, you also get the effect that *suppliers* stop trying to screw you over [?]. Because if you say their product is *unreliable*, they simply won't sell much anymore.

**[2:53]** For example, we might notice that cheap components ordered from China won't arrive on time according to the *tracking*. Then we could quickly reorder the components that would arrive late, and that would cost us money, from Mouser via DHL Express.

**[3:12]** Period.
