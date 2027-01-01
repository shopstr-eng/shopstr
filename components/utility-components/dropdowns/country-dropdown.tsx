import { useMemo } from "react";
import { Select, SelectItem, SelectSection } from "@heroui/react";
import locations from "../../../public/locationSelection.json";

const CountryDropdown = ({ value, ...props }: { [x: string]: any }) => {
  // Saved addresses can hold a country typed as free text (e.g. "USA"). List it
  // too, so the field shows the country the order will use.
  const unlistedCountry =
    value && !locations.countries.some(({ country }) => country === value)
      ? value
      : undefined;

  const countryOptions = useMemo(() => {
    const headingClasses =
      "flex w-full py-1.5 px-2 dark:bg-dark-bg bg-light-bg shadow-small rounded-small";

    const countryOptions = (
      <SelectSection
        key={"countryOptions"}
        classNames={{
          heading: headingClasses,
        }}
        className="text-light-text dark:text-dark-text"
      >
        {[
          ...(unlistedCountry ? [{ country: unlistedCountry }] : []),
          ...locations.countries,
        ].map((country) => {
          return (
            <SelectItem
              key={country.country}
              classNames={{
                wrapper: "dark:bg-dark-bg bg-dark-bg",
              }}
            >
              {country.country}
            </SelectItem>
          );
        })}
      </SelectSection>
    );
    return [countryOptions];
  }, [unlistedCountry]);

  return (
    <Select
      {...props}
      selectedKeys={value ? [value] : []}
      className="text-light-text dark:text-dark-text mt-2"
    >
      {countryOptions}
    </Select>
  );
};

export default CountryDropdown;
