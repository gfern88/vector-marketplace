"""Build places.tsv from the pinned GeoNames Australian postal-code snapshot."""
import argparse
import hashlib
import io
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZipFile

SOURCE = "https://download.geonames.org/export/zip/AU.zip"
SHA256 = "0db8934e434ffa315e8d56860df0a107d67c02a8b08071b641a5ad0c53005dec"
ZONES = {
    "ACT": "Australia/Sydney", "NSW": "Australia/Sydney", "NT": "Australia/Darwin",
    "QLD": "Australia/Brisbane", "SA": "Australia/Adelaide", "TAS": "Australia/Hobart",
    "VIC": "Australia/Melbourne", "WA": "Australia/Perth",
}
ISLANDS = {
    "2899": "Pacific/Norfolk", "6798": "Indian/Christmas", "6799": "Indian/Cocos",
}
POSTAL_RANGES = ((200, 299), (900, 999), (1000, 1999), (5800, 5999),
                 (6800, 6999), (7800, 7999), (8000, 8999), (9000, 9999))
POSTAL_CODES = {"0801", "0803", "2001", "2006", "3001", "4001", "4029", "5001", "6001", "7001"}


def build(archive):
    if hashlib.sha256(archive).hexdigest() != SHA256:
        raise ValueError("Source differs from the pinned GeoNames snapshot")
    with ZipFile(io.BytesIO(archive)) as source:
        lines = source.read("AU.txt").decode("utf-8").splitlines()
    places = {}
    for line in lines:
        country, postcode, name, _, state, lga, _, _, _, lat, lon, accuracy = line.split("\t")
        if country != "AU" or state not in ZONES or len(postcode) != 4 or not postcode.isascii() or not postcode.isdigit():
            raise ValueError(f"Unexpected GeoNames record: {line}")
        name = name.strip()
        key = (state, postcode, name.casefold())
        zone = ZONES[state]
        special_zone = ISLANDS.get(postcode)
        if postcode == "2898":
            special_zone = "Australia/Lord_Howe"
        elif postcode == "6443" and name in {"Caiguna", "Cocklebiddy", "Madura", "Mundrabilla", "Eucla"}:
            special_zone = "Australia/Eucla"
        elif state == "NSW" and (lga == "Broken Hill" or name in {"Silverton", "Stephens Creek"}):
            special_zone = "Australia/Broken_Hill"
        postal = name.casefold().endswith((" dc", " gpo", " lpo", " mail centre", " po boxes")) or postcode in POSTAL_CODES or any(low <= int(postcode) <= high for low, high in POSTAL_RANGES)
        quality = int(accuracy or 0)
        usable = (not postal and postcode not in ISLANDS and quality >= 4 and lat and lon
                  and -55 <= float(lat) <= -9 and 96 <= float(lon) <= 168)
        row = (state, postcode, name, special_zone or zone, "1" if postal else "0",
               lat if usable else "", lon if usable else "")
        if key not in places or quality > places[key][0]:
            places[key] = (quality, row)
    # Australia Post's public postcode finder identifies this code as PO Boxes.
    places[("ACT", "0200", "australian national university")] = (
        0, ("ACT", "0200", "Australian National University", "Australia/Sydney", "1", "", ""),
    )
    return "".join("\t".join(places[key][1]).rstrip("\t") + "\n" for key in sorted(places))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="A local copy matching the pinned source checksum")
    parser.add_argument("--output", type=Path, default=Path(__file__).with_name("places.tsv"))
    args = parser.parse_args()
    if args.archive:
        data = args.archive.read_bytes()
    else:
        with urlopen(SOURCE, timeout=30) as response:
            data = response.read()
    args.output.write_text(build(data), encoding="utf-8", newline="\n")
