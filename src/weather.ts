// Today's weather in the user's city, for suggestions only. Food never depends on it: if it is slow or down, there is simply no suggestion.
import { weatherIdea, type User } from "./rules";

const TIMEOUT_MS = 1500;

export async function getWeather({ lat, lng }: Pick<User, "lat" | "lng">) {
  try {
    // Only the city centre is sent, never anything about the user. Cloudflare keeps the answer for 30 minutes.
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=apparent_temperature,weather_code`,
      { signal: AbortSignal.timeout(TIMEOUT_MS), cf: { cacheTtl: 1800, cacheEverything: true } });
    const { current } = (await response.json()) as { current: { apparent_temperature: number; weather_code: number } };
    return weatherIdea(current.apparent_temperature, current.weather_code);
  } catch (error) {
    console.error("weather unavailable:", String(error));
    return null;
  }
}
