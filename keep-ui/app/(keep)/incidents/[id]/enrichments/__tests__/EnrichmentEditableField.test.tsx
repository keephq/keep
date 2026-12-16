import React from "react";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { EnrichmentEditableField } from "../EnrichmentEditableField";

jest.mock("next/navigation", () => ({
  useRouter: jest.fn(() => ({ push: jest.fn() })),
}));

describe("EnrichmentEditableField", () => {
  it.each([
    {
      result: { records: [{ host: "api-1" }] },
      expectedText: '"host": "api-1"',
    },
    { result: [{ value: 42 }], expectedText: '"value": 42' },
  ])(
    "renders structured enrichment values safely",
    ({ result, expectedText }) => {
      render(
        <EnrichmentEditableField
          name="query result"
          value={result}
          onUpdate={jest.fn()}
        />
      );

      expect(
        screen.getByText((_content, element) => element?.tagName === "PRE")
      ).toHaveTextContent(expectedText);
    }
  );
});
