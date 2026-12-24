# Australian locality lookup

Contains data from [GeoNames](https://www.geonames.org/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Source is the Australian postal-code export [AU.zip](https://download.geonames.org/export/zip/AU.zip), dated 24 December 2026 in the ZIP, with SHA-256 `0db8934e434ffa315e8d56860df0a107d67c02a8b08071b641a5ad0c53005dec`. Its bundled readme identifies the licence. The derived TSV contains 18,559 locality records spanning all eight Australian state and territory postal abbreviations. External territories retain their mailing abbreviations.

The importer drops unused source fields, deduplicates identical state, postcode and case-insensitive locality combinations, preserves postcode strings and selects the duplicate with the highest source accuracy. It withholds absent, postal-only, out-of-range and low-confidence coordinates. GeoNames places external island codes 2899, 6798 and 6799 on the mainland in this release. Their coordinates are withheld. The postal-only flag covers known postal-only ranges and selected special codes. It is a conservative classification and does not certify street delivery when false. The supplemental 0200 record and Darwin 0801 and 0803 classifications come from the public [Australia Post postcode finder for 0200](https://auspost.com.au/postcode/200) and [the Darwin postcode listing](https://auspost.com.au/postcode/080).

Time zones are IANA identifiers, with state defaults and overrides for Broken Hill and nearby known localities, Eucla and nearby highway communities, Lord Howe Island, Norfolk Island, Christmas Island and the Cocos (Keeling) Islands. This lookup cannot resolve every local or unofficial time convention near state borders. See the [IANA Australasia timezone data](https://data.iana.org/time-zones/tzdb/australasia).

To reproduce the checked-in result from a copy of the pinned archive:

```sh
python3 packages/places/import.py --archive /path/to/AU.zip
```

The importer can also download the upstream archive, but its validation will reject a newer snapshot until the checksum and attribution are updated. The generated columns are mailing state, postcode, locality, IANA time zone, postal-only flag, latitude and longitude. Search is local, supports locality/state/postcode token prefixes, ranks exact matches first and returns up to 50 candidates. A result identifies a locality, so present ambiguous matches for selection and treat coordinates as approximate locality points.
