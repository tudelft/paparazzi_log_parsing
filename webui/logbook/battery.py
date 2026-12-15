"""The battery of an aircraft as its Paparazzi airframe describes it, for the flight page's battery charts.

The flight page computes everything else (cell voltage, internal resistance, energy used and left) from the path in
the browser; this only reads the airframe defines, as the ground station does: ``BAT_NB_CELLS``, ``BAT_TYPE``
(chemistry), ``BAT_CAPACITY`` (mAh, or Ah with ``unit="Ah"``), ``BAT_CELL_RESISTANCE`` (mOhm per cell, or Ohm) and
the alarm levels ``LOW_BAT_LEVEL``, ``CRITIC_BAT_LEVEL`` and ``CATASTROPHIC_BAT_LEVEL`` (V of the pack). A value the
airframe does not set is None: the page then guesses it (cells from the voltage, LiPo, 3.5/3.25/3.0 V per cell).
"""
import xml.etree.ElementTree as ET

CHEMISTRIES = {"LIPO": "lipo", "LIHV": "lihv", "LIPOHV": "lihv", "LIION": "liion", "LIFE": "life", "LIFEPO4": "life"}


def _defines(xml):
    """{full name: (value, unit)} of every <define> in the airframe's sections (with the section prefix)."""
    try:
        root = ET.fromstring(xml)
    except ET.ParseError:
        return {}
    out = {}
    for section in root.iter("section"):
        prefix = section.get("prefix", "")
        for define in section.findall("define"):
            name = define.get("name")
            if name:
                out.setdefault(prefix + name, ((define.get("value") or "").strip().strip('"'), define.get("unit") or ""))
    return out


def _number(text):
    try:
        value = float(text)
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def airframe_battery(xml):
    """The battery settings of an airframe XML (None when there is no airframe)."""
    if not xml:
        return None
    defines = _defines(xml)

    def value(name):
        return _number(defines.get(name, ("", ""))[0])

    def unit(name):
        return defines.get(name, ("", ""))[1].lower()

    cells = value("BAT_NB_CELLS")
    capacity = value("BAT_CAPACITY")
    if capacity is not None and unit("BAT_CAPACITY") == "ah":
        capacity *= 1000
    resistance = value("BAT_CELL_RESISTANCE")
    if resistance is not None and unit("BAT_CELL_RESISTANCE") == "ohm":
        resistance *= 1000
    chemistry = defines.get("BAT_TYPE", ("", ""))[0].upper().replace("_", "").replace("-", "").replace(" ", "")
    return {
        "cells": int(cells) if cells else None,
        "chemistry": CHEMISTRIES.get(chemistry),
        "capacity_mah": capacity,
        "resistance_mohm": resistance,
        "low_v": value("LOW_BAT_LEVEL"),
        "critic_v": value("CRITIC_BAT_LEVEL"),
        "catastrophic_v": value("CATASTROPHIC_BAT_LEVEL"),
    }
