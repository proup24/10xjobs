import { Injectable } from '@nestjs/common';
import { DatabaseService } from 'src/database';
import { cityForms } from './city-forms';
import { foldPlaceName } from './fold';
import type { PlaceVocabulary } from './resolver';

/** Reads the places the resolver matches against. */
export abstract class PlaceVocabularyRepository {
  /**
   * Approved regions and countries, their links, and every city (approved or
   * proposed) keyed by country and folded name or alias. `citiesSeenBy` leaves
   * out the cities first seen after it.
   */
  abstract load(opts?: { citiesSeenBy?: Date }): Promise<PlaceVocabulary>;
  /**
   * Changes whenever the cities change in a way that can move a place, and not when they are
   * only sighted again. Whoever keeps a list built from the cities reads this before the list:
   * a change in between then costs one reload too many, never a list that stays old.
   */
  abstract citiesSignature(): Promise<string>;
}

@Injectable()
export class PrismaPlaceVocabularyRepository extends PlaceVocabularyRepository {
  constructor(private readonly database: DatabaseService) {
    super();
  }

  async citiesSignature(): Promise<string> {
    const { db } = this.database;
    // The columns `cityForms`, `load` and the matcher's `loadPlaceIndex` read: a new one there
    // belongs here too. "firstSeenAt" is among them (it settles a shared spelling) and is
    // written once. A row's text quotes its values, so two different lists never read the same.
    const [row] = await db.query(
      db.raw
        .sql`SELECT COALESCE(md5(string_agg(ROW(id, name, aliases, "countryCode", status, "firstSeenAt")::text, ',' ORDER BY id)), '') AS signature
          FROM cities`
        .returnsRow({ signature: 'pg/text@1' })
        .build(),
    );
    return row.signature as string;
  }

  async load(opts: { citiesSeenBy?: Date } = {}): Promise<PlaceVocabulary> {
    const { public: tables } = this.database.db.orm;
    const regions = new Set(
      (await tables.RegionTerm.where({ status: 'approved' }).all()).map(
        (r) => r.code,
      ),
    );
    const countryRows = await tables.Country.where({
      status: 'approved',
    }).all();
    const countries = new Set(countryRows.map((c) => c.code));
    const countryNames = new Map<string, string>();
    for (const c of countryRows) {
      for (const n of [c.label, ...c.aliases]) {
        const key = foldPlaceName(n);
        if (key !== '' && !countryNames.has(key)) countryNames.set(key, c.code);
      }
    }
    const regionCountries = new Map<string, Set<string>>();
    for (const link of await tables.RegionCountry.all()) {
      const set = regionCountries.get(link.regionCode) ?? new Set<string>();
      set.add(link.countryCode);
      regionCountries.set(link.regionCode, set);
    }
    const { citiesSeenBy } = opts;
    // Every city is proposed or approved, so none is left out for its status.
    const rows = (await tables.City.all()).filter(
      (r) => !citiesSeenBy || r.firstSeenAt <= citiesSeenBy,
    );
    const cities = cityForms(rows);
    const cityNames = new Map(rows.map((r) => [r.id, r.name]));
    const cityCountries = new Map<string, Set<string>>();
    for (const r of rows) {
      for (const n of [r.name, ...r.aliases]) {
        const key = foldPlaceName(n);
        if (key === '') continue;
        const set = cityCountries.get(key) ?? new Set<string>();
        set.add(r.countryCode);
        cityCountries.set(key, set);
      }
    }
    return {
      regions,
      countries,
      cities,
      cityNames,
      regionCountries,
      countryNames,
      cityCountries,
    };
  }
}
