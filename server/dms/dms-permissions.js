// Berechtigungen des DMS - ausschliesslich serverseitig verbindlich.
//
// Das Modell steht in docs/DMS-PERMISSIONS.md. Kurz:
//  1. Rolle erlaubt die Aktion ueberhaupt,
//  2. Akte (Mitarbeiter/Objekt) muss im erlaubten Bereich liegen,
//  3. vertrauliche Dokumente brauchen zusaetzlich eine ausdrueckliche Freigabe,
//  4. Mitarbeiter sehen nur ausdruecklich freigegebene EIGENE Dokumente.
'use strict';

const STAFF = ['management', 'admin', 'dispatcher', 'site_lead'];

// Rollen, die Dokumente im eigenen Bereich verwalten (hochladen/bearbeiten) duerfen.
function canManageDocuments(role) { return STAFF.includes(role); }
// Archivieren/Loeschen: nur Geschaeftsfuehrung und Administration.
function canArchiveOrDelete(role) { return ['management', 'admin'].includes(role); }
// Endgueltig loeschen: nur Geschaeftsfuehrung.
function canPurge(role) { return role === 'management'; }
// DMS-Einstellungen und Berechtigungen vergeben: nur Geschaeftsfuehrung.
function canAdminister(role) { return role === 'management'; }

// Darf der Benutzer Personalakten dieses Mitarbeiters grundsaetzlich sehen?
// management: ja; admin: nur mit ausdruecklicher Freigabe; employee: nur eigene, freigegebene.
function canSeePersonalFile(user, employeeId, permissions) {
  if (user.role === 'management') return true;
  if (user.role === 'admin') return hasPermission(permissions, user.id, { employeeId, kind: 'view' });
  if (user.role === 'employee') {
    return user.employeeId === employeeId && hasPermission(permissions, user.id, { employeeId, kind: 'view' });
  }
  return false; // dispatcher, site_lead: keine Personalakten
}

// Darf der Benutzer die Objektakte dieses Objekts sehen?
function canSeeSiteFile(user, siteId, scope) {
  if (user.role === 'employee') return false;
  if (['management', 'admin', 'dispatcher'].includes(user.role)) return true;
  if (user.role === 'site_lead') return (scope.siteIds || []).includes(siteId);
  return false;
}

function hasPermission(permissions, userId, { employeeId = null, siteId = null, kind = 'view' }) {
  const column = kind === 'edit' ? 'can_edit' : kind === 'approve' ? 'can_approve' : 'can_view';
  return (permissions || []).some((p) => p.user_id === userId
    && p[column]
    && (p.employee_id === null || p.employee_id === employeeId)
    && (p.site_id === null || p.site_id === siteId));
}

// Zentrale Pruefung fuer EIN Dokument. Gibt { ok, reason } zurueck.
// Wird bei JEDEM Endpunkt aufgerufen (Liste, Suche, Vorschau, Download, Version).
function canAccessDocument(user, document, scope, permissions, kind = 'view') {
  if (!document || document.deleted_at) return { ok: false, reason: 'Dokument nicht gefunden' };
  const confidential = ['vertraulich', 'streng-vertraulich'].includes(document.vertraulichkeit);

  // Mitarbeiter: nur eigene, ausdruecklich freigegebene Dokumente.
  if (user.role === 'employee') {
    if (document.employee_id !== user.employeeId || !user.employeeId) return { ok: false, reason: 'Keine Berechtigung' };
    if (!hasPermission(permissions, user.id, { employeeId: document.employee_id, kind: 'view' })) {
      return { ok: false, reason: 'Dokument nicht freigegeben' };
    }
    // Mitarbeiter duerfen ausschliesslich LESEN: keine vorzeitige Rueckgabe,
    // sonst wuerde die Pruefung fuer Bearbeiten/Freigeben uebersprungen.
    if (kind !== 'view') return { ok: false, reason: 'Mitarbeiter dürfen Dokumente nur einsehen' };
    return { ok: true };
  }

  if (document.employee_id) {
    // Personalakte: eigene Regel (admin nur mit Freigabe).
    if (!canSeePersonalFile(user, document.employee_id, permissions)) return { ok: false, reason: 'Keine Berechtigung für diese Personalakte' };
  } else if (document.site_id) {
    if (!canSeeSiteFile(user, document.site_id, scope)) return { ok: false, reason: 'Keine Berechtigung für dieses Objekt' };
  } else if (!['management', 'admin', 'dispatcher'].includes(user.role)) {
    return { ok: false, reason: 'Keine Berechtigung' };
  }

  // Vertrauliche Dokumente: zusaetzlich ausdrueckliche Freigabe - fuer ALLE
  // Rollen, auch fuer Geschaeftsfuehrung/Administration (docs/DMS-PERMISSIONS.md:
  // "auch fuer Administrator und Geschaeftsfuehrung"). Es gibt keine stille
  // Rollenausnahme; die Einsicht wird in jedem Fall protokolliert.
  if (confidential && !hasPermission(permissions, user.id, {
    employeeId: document.employee_id, siteId: document.site_id, kind: 'view'
  })) {
    return { ok: false, reason: 'Vertrauliches Dokument – keine Freigabe' };
  }

  // LESEN IST NICHT BEARBEITEN: Schreibende Aktionen (Bearbeiten, neue Version,
  // Schlagworte, Ordner, Version wiederherstellen) verlangen zusaetzlich eine
  // can_edit-Freigabe. Geschaeftsfuehrung hat sie immer; Admin nur mit Freigabe.
  if (kind === 'edit' && user.role !== 'management') {
    if (!hasPermission(permissions, user.id, { employeeId: document.employee_id, siteId: document.site_id, kind: 'edit' })) {
      return { ok: false, reason: 'Keine Bearbeitungs-Berechtigung' };
    }
  }
  // Freigeben: eigene, unabhaengige Berechtigung (wird im Freigabe-Endpunkt geprueft).
  if (kind === 'approve' && user.role !== 'management') {
    if (!hasPermission(permissions, user.id, { employeeId: document.employee_id, siteId: document.site_id, kind: 'approve' })) {
      return { ok: false, reason: 'Keine Freigabe-Berechtigung' };
    }
  }
  return { ok: true };
}

// Version wiederherstellen: laut Rollentabelle nur management und admin.
function canRestoreVersion(role) { return ['management', 'admin'].includes(role); }

// --- Ordnerbereiche (dms_folders.scope) -----------------------------------
// scope = 'allgemein' (fuer alle Mitarbeiterrollen sichtbar) oder eine
// Objekt-ID. Vollrollen sehen/verwalten alle Ordner; eine Objektleitung nur
// Ordner ihres Objektbereichs (plus 'allgemein' lesend). Mitarbeiter sehen
// keine Ordner.
function folderScope(folder) { return (folder && folder.scope) || 'allgemein'; }

function canSeeFolder(user, scope, folder) {
  if (user.role === 'employee') return false;
  if (scope.full) return true;
  if (user.role !== 'site_lead') return false;
  const value = folderScope(folder);
  return value === 'allgemein' || (scope.siteIds || []).includes(value);
}

function canManageFolder(user, scope, folder) {
  if (!canManageDocuments(user.role)) return false;
  if (scope.full) return true;
  if (user.role !== 'site_lead') return false;
  const value = folderScope(folder);
  return value !== 'allgemein' && (scope.siteIds || []).includes(value);
}

// Darf ein Dokument in diesen Ordner gelegt werden? Vollrollen: jeder sichtbare
// Ordner; Objektleitung: nur Ordner des eigenen Objektbereichs.
function canAssignToFolder(user, scope, folder) {
  if (!folder) return true;
  if (scope.full) return true;
  if (user.role !== 'site_lead') return false;
  const value = folderScope(folder);
  return value !== 'allgemein' && (scope.siteIds || []).includes(value);
}

module.exports = { canManageDocuments, canArchiveOrDelete, canPurge, canAdminister,
  canSeePersonalFile, canSeeSiteFile, hasPermission, canAccessDocument,
  canRestoreVersion, canSeeFolder, canManageFolder, canAssignToFolder, folderScope };
