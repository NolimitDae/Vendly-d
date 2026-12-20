import { render, screen } from "@testing-library/react";
import { BookingProtection, TrustBadges } from "./TrustBadges";

describe("TrustBadges", () => {
  it("shows ID verified and the usual reply time", () => {
    render(<TrustBadges trust={{ id_verified: true, reply_time_label: "within an hour" }} />);
    expect(screen.getByText("ID verified")).toBeInTheDocument();
    expect(screen.getByText("Usually replies within an hour")).toBeInTheDocument();
  });

  it("renders nothing without anything to show", () => {
    const { container } = render(<TrustBadges trust={{ id_verified: false, reply_time_label: null }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("explains booking protection", () => {
    render(<BookingProtection />);
    expect(screen.getByText(/Vendly holds your payment/)).toBeInTheDocument();
  });
});
