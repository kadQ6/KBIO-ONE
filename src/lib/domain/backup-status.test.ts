import { describe, expect, it } from "vitest";
import { backupAlert, parseBackupStatus } from "./backup-status";

const now = new Date("2026-12-11T10:00:00Z");

describe("parseBackupStatus", () => {
  it("lit un état valide", () => {
    expect(parseBackupStatus('{"state":"ok","at":"2026-12-11T03:20:00Z","offsite":"off"}')).toEqual({ state: "ok", at: "2026-12-11T03:20:00Z", offsite: "off" });
  });
  it("refuse un contenu absent, mal formé ou incomplet", () => {
    expect(parseBackupStatus(null)).toBeNull();
    expect(parseBackupStatus("pas du json")).toBeNull();
    expect(parseBackupStatus('{"state":"peut-être","at":"2026-12-11T03:20:00Z"}')).toBeNull();
    expect(parseBackupStatus('{"state":"ok","at":"hier"}')).toBeNull();
  });
  it("ignore une valeur hors serveur inconnue", () => {
    expect(parseBackupStatus('{"state":"ok","at":"2026-12-11T03:20:00Z","offsite":"bof"}')).toEqual({ state: "ok", at: "2026-12-11T03:20:00Z" });
  });
});

describe("backupAlert", () => {
  it("aucune alerte pour une sauvegarde réussie récente", () => {
    expect(backupAlert({ state: "ok", at: "2026-12-11T03:20:00Z", offsite: "ok" }, now)).toBeNull();
    expect(backupAlert({ state: "ok", at: "2026-12-11T03:20:00Z", offsite: "off" }, now)).toBeNull();
  });
  it("échec, copie hors serveur en échec, ancienneté, absence", () => {
    expect(backupAlert({ state: "failed", at: "2026-12-11T03:20:00Z" }, now)).toBe("failed");
    expect(backupAlert({ state: "ok", at: "2026-12-11T03:20:00Z", offsite: "failed" }, now)).toBe("offsite_failed");
    expect(backupAlert({ state: "ok", at: "2026-12-09T21:59:00Z" }, now)).toBe("stale");
    expect(backupAlert({ state: "ok", at: "2026-12-09T22:01:00Z" }, now)).toBeNull();
    expect(backupAlert(null, now)).toBe("missing");
  });
});
