import { parseZapsnagNote } from "@/utils/parsers/zapsnag-parser";
import { NostrEvent } from "@/utils/types/types";

const createEvent = (content: string, id = "event-123"): NostrEvent => ({
  id,
  pubkey: "pubkey-123",
  created_at: 1620000000,
  kind: 1,
  tags: [],
  content,
  sig: "sig",
});

describe("parseZapsnagNote", () => {
  it.each(["", "0", "-1", "1.5", "2 left", "9007199254740992"])(
    "ignores an invalid stock quantity of %j",
    (quantity) => {
      const event = createEvent("Selling a cool hat price: 5000 sats #zapsnag");
      event.tags = [["quantity", quantity]];

      expect(parseZapsnagNote(event).quantity).toBeUndefined();
    }
  );

  it("extracts price and default currency (sats) correctly", () => {
    const event = createEvent("Selling a cool hat price: 5000 sats #zapsnag");
    const result = parseZapsnagNote(event);

    expect(result.price).toBe(5000);
    expect(result.currency).toBe("sats");
  });

  it("extracts USD currency correctly", () => {
    const event = createEvent("Consultation cost: 50 USD");
    const result = parseZapsnagNote(event);

    expect(result.price).toBe(50);
    expect(result.currency).toBe("USD");
  });

  it("extracts decimal fiat prices without dropping cents or currency", () => {
    const formEvent = createEvent(
      "Sticker pack\n\nPrice: 19.99 USD\n\n#zapsnag\nhttps://img.com/a.jpg"
    );
    const formResult = parseZapsnagNote(formEvent);
    expect(formResult.price).toBe(19.99);
    expect(formResult.currency).toBe("USD");
    expect(formResult.title).toBe("Sticker pack");

    const inlineEvent = createEvent("Sticker pack price: 4.50 EUR #zapsnag");
    const inlineResult = parseZapsnagNote(inlineEvent);
    expect(inlineResult.price).toBe(4.5);
    expect(inlineResult.currency).toBe("EUR");
    expect(inlineResult.title).toBe("Sticker pack");
  });

  it("extracts other supported fiat currencies from currencySelection", () => {
    const gbpEvent = createEvent(
      "Tea set\n\nPrice: 24.50 GBP\n\n#zapsnag\nhttps://img.com/a.jpg"
    );
    const gbpResult = parseZapsnagNote(gbpEvent);
    expect(gbpResult.price).toBe(24.5);
    expect(gbpResult.currency).toBe("GBP");

    const cadEvent = createEvent("Maple syrup price: 15 CAD #zapsnag");
    const cadResult = parseZapsnagNote(cadEvent);
    expect(cadResult.price).toBe(15);
    expect(cadResult.currency).toBe("CAD");
    expect(cadResult.title).toBe("Maple syrup");
  });

  it("does not misread lowercase prose words matching ISO currency codes in freeform notes", () => {
    const event = createEvent("Vintage mug price: 100 all included #zapsnag");
    const result = parseZapsnagNote(event);
    expect(result.price).toBe(100);
    expect(result.currency).toBe("sats");
    expect(result.title).toBe("Vintage mug all included");
  });

  it("handles prices with commas", () => {
    const event = createEvent("Lambo price: 1,000,000 sats");
    const result = parseZapsnagNote(event);

    expect(result.price).toBe(1000000);
  });

  it.each([
    ["Retail price: 90000 sats, today only", 21000, "SAT", "sats"],
    ["They cost 5 to ship", 21000, "SAT", "sats"],
    ["Retail price: 40 USD", 25, "EUR", "EUR"],
    ["Old listing said\n\nPrice: 100 SAT", 21000, "SAT", "sats"],
  ])(
    "reads the form's price line when the description is %j",
    (description, price, currency, expectedCurrency) => {
      const result = parseZapsnagNote(
        createEvent(
          `${description}\n\nPrice: ${price} ${currency}\n\n#zapsnag\nhttps://img.com/a.jpg`
        )
      );

      expect(result.price).toBe(price);
      expect(result.currency).toBe(expectedCurrency);
      expect(result.title).toBe(description);
    }
  );

  it("reads the last price line when an old flash sale is pasted into the description", () => {
    const oldSale =
      "Hat\n\nPrice: 100 SAT\n\n#zapsnag\nhttps://img.com/old.jpg";
    const result = parseZapsnagNote(
      createEvent(
        `${oldSale}\n\nPrice: 21000 SAT\n\n#zapsnag\nhttps://img.com/new.jpg`
      )
    );

    expect(result.price).toBe(21000);
    expect(result.currency).toBe("sats");
  });

  it("extracts the first image URL found", () => {
    const event = createEvent(
      "Check this https://example.com/image.jpg and https://example.com/other.png"
    );
    const result = parseZapsnagNote(event);

    expect(result.images[0]).toBe("https://example.com/image.jpg");
  });

  it("uses RoboHash fallback when no image is present", () => {
    const event = createEvent("Just text, no images", "unique-id-999");
    const result = parseZapsnagNote(event);

    expect(result.images[0]).toBe("https://robohash.org/unique-id-999");
  });

  it("generates a clean title by removing price, tags, and URLs", () => {
    const content = "Super Cool Item price: 100 https://img.com/a.jpg #zapsnag";
    const event = createEvent(content);
    const result = parseZapsnagNote(event);

    expect(result.title).toBe("Super Cool Item");
  });

  it("truncates very long titles", () => {
    const longText =
      "This is a very very very long description that should be truncated because it is used as a title and is definitely over fifty characters long";
    const event = createEvent(longText);
    const result = parseZapsnagNote(event);

    expect(result.title.length).toBeLessThanOrEqual(53);
    expect(result.title).toContain("...");
  });

  it("defaults to 'Flash Sale Item' if content is empty after cleaning", () => {
    const event = createEvent("https://img.com/a.jpg #zapsnag");
    const result = parseZapsnagNote(event);

    expect(result.title).toBe("Flash Sale Item");
  });
});
