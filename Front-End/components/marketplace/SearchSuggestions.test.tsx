import { act, render, screen } from "@testing-library/react";
import SearchSuggestions from "./SearchSuggestions";
import { MarketplaceService } from "@/service/marketplace/marketplace.service";

jest.mock("@/service/marketplace/marketplace.service", () => ({ MarketplaceService: { suggest: jest.fn() } }));

describe("SearchSuggestions", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("suggests kinds of service, packages and vendors once typing pauses", async () => {
    (MarketplaceService.suggest as jest.Mock).mockResolvedValue({
      data: {
        data: {
          categories: [{ id: "c1", name: "Photo Booth" }],
          services: [{ id: "l1", title: "Digital iPad Photo Booth", image: null, category: "Photo Booth" }],
          vendors: [{ id: "v1", name: "Sam", business_name: "XQshots", handle: "xqshotz", logo_url: null, avatar_url: null, avg_rating: 5 }],
        },
      },
    });
    const onCategory = jest.fn();
    render(<SearchSuggestions text="photo" open onCategory={onCategory} onSearch={jest.fn()} onClose={jest.fn()} />);
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    expect(MarketplaceService.suggest).toHaveBeenCalledWith("photo");
    expect(screen.getByText("Digital iPad Photo Booth").closest("a")).toHaveAttribute("href", "/marketplace/l1");
    expect(screen.getByText("XQshots").closest("a")).toHaveAttribute("href", "/v/xqshotz");
    act(() => screen.getAllByText("Photo Booth")[0].closest("button")!.click());
    expect(onCategory).toHaveBeenCalledWith({ id: "c1", name: "Photo Booth" });
  });

  it("asks for nothing under 2 letters", () => {
    render(<SearchSuggestions text="p" open onCategory={jest.fn()} onSearch={jest.fn()} onClose={jest.fn()} />);
    jest.advanceTimersByTime(300);
    expect(MarketplaceService.suggest).not.toHaveBeenCalled();
  });
});
