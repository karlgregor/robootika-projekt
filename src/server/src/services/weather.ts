import { z } from "zod";

export const weatherArguments = z
  .object({ location: z.string().trim().min(1).max(100) })
  .strict();
export const weatherTool = {
  type: "function" as const,
  function: {
    name: "get_weather",
    description:
      "Fetch current outdoor weather and a 7-day forecast for a city. Use for weather questions, including Tallinn. Ask the user for a city if none is known.",
    parameters: {
      type: "object",
      properties: {
        location: {
          type: "string",
          description: "City name, with country if known",
        },
      },
      required: ["location"],
      additionalProperties: false,
    },
  },
};
const placeSchema = z.object({
  results: z
    .array(
      z.object({
        name: z.string(),
        country: z.string().optional(),
        latitude: z.number(),
        longitude: z.number(),
      }),
    )
    .optional(),
});
const values = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.null()]),
);
const forecastSchema = z.object({
  current: values,
  current_units: z.record(z.string(), z.string()),
  daily: z.record(
    z.string(),
    z.array(z.union([z.string(), z.number(), z.null()])),
  ),
  daily_units: z.record(z.string(), z.string()),
});

export class WeatherService {
  constructor(private readonly request: typeof fetch = fetch) {}
  private async json(url: URL) {
    const response = await this.request(url, {
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw new Error("Weather service unavailable");
    return response.json();
  }
  async getWeather(input: unknown): Promise<unknown> {
    const { location } = weatherArguments.parse(input);
    const geo = new URL("https://geocoding-api.open-meteo.com/v1/search");
    geo.search = new URLSearchParams({
      name: location,
      count: "1",
      language: "en",
      format: "json",
    }).toString();
    const place = placeSchema.parse(await this.json(geo)).results?.[0];
    if (!place)
      return {
        error: "Location not found. Ask for a more specific city name.",
      };
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.search = new URLSearchParams({
      latitude: String(place.latitude),
      longitude: String(place.longitude),
      timezone: "auto",
      forecast_days: "7",
      current:
        "temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m",
      daily:
        "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    }).toString();
    const forecast = forecastSchema.parse(await this.json(url));
    return {
      source: "Open-Meteo",
      sourceUrl: "https://open-meteo.com/",
      fetchedAt: new Date().toISOString(),
      location: place,
      ...forecast,
    };
  }
}
