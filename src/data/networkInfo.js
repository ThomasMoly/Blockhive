import pc from "../img/pc.svg";
import laptop from "../img/laptop.svg";
import mobile from "../img/mobile.svg";

export const mission = {
  eyebrow: "The Mission",
  titleLine1: "The Network",
  titleLine2: "Needs You",
  body:
    "Raptoreum is only as strong as the people who run it. No company owns it and no data center decides its future. Every device that joins makes the network harder to attack, harder to control, and one step closer to a compute grid owned by its users.",
  cards: [
    { num: "01", label: "Secure the chain", text: "Every hash you add makes Raptoreum harder to attack. A network spread across thousands of homes can't be captured by one big farm." },
    { num: "02", label: "Build the grid", text: "Your device joins a distributed compute network. Between mining jobs, it picks up real DCP compute work, so idle CPUs do useful work." },
    { num: "03", label: "Be counted early", text: "The people who show up first are the ones who build it. We're building a way to recognize early supporters for their loyalty." }
  ],
  stats: [
    { value: "0.003%", label: "Of the whole network, from one computer", color: "green" },
    { value: "3%", label: "From 1,000 of us", color: "green" }
  ],
  cta: { label: "Join the network", onClickKey: "join" }
};

export const devices = {
  eyebrow: "What each device adds",
  intro:
    "Every device counts. Here's how much each one adds to the network, what it mines, and what the electricity costs to run it.",
  items: [
    {
      type: "PC",
      yours: true,
      image: pc,
      hashrate: "180",
      hashrateNote: "Measured",
      rows: [
        { label: "Share of network", value: "0.003%", tone: "green" },
        { label: "Coins per day", value: "80" },
        { label: "Value per day", value: "$0.003" },
        { label: "Value per month", value: "$0.087" },
        { label: "Electricity per day (~50 W)", value: "$0.18", tone: "red" }
      ],
      note: "Measured using all CPU cores. Older or smaller computers will be slower."
    },
    {
      type: "Laptop",
      image: laptop,
      hashrate: "50",
      hashrateNote: "Measured",
      rows: [
        { label: "Share of network", value: "0.002%", tone: "green" },
        { label: "Coins per day", value: "22" },
        { label: "Value per day", value: "$0.001" },
        { label: "Value per month", value: "$0.024" },
        { label: "Electricity per day (~8 W)", value: "$0.029", tone: "red" }
      ],
      note: "Measured on 4 CPU cores. Mining slows down on battery power or when the laptop gets hot. Keep it plugged in."
    },
    {
      type: "Mobile",
      image: mobile,
      hashrate: "90",
      hashrateNote: "Estimate",
      rows: [
        { label: "Share of network", value: "0.002%", tone: "green" },
        { label: "Coins per day", value: "40" },
        { label: "Value per day", value: "$0.001" },
        { label: "Value per month", value: "$0.043" },
        { label: "Electricity per day (~5 W)", value: "$0.018", tone: "red" }
      ],
      note: "Estimate. Phones slow down as they heat up and stop mining when the screen locks. Keep it plugged in."
    }
  ]
};

export const straightTalk = {
  label: "Straight talk",
  text: "Earnings from a single device are small. The value is in the network growing, not in any one device's payout."
};