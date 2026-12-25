import data from "./cities.json" with { type: "json" };

export type City = { name: string; aliases: string[]; country: string; continent: string };

export const cities: City[] = data;
