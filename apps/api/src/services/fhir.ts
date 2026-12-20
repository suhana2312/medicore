import type { Appointment, Encounter, LabOrder, LabResult, Patient } from '../types.js';

export function toFhirPatient(patient: Patient) {
  return {
    resourceType: 'Patient',
    id: patient.id,
    meta: { profile: ['http://hl7.org/fhir/StructureDefinition/Patient'] },
    identifier: [{ system: 'urn:medicore:mrn', value: patient.mrn }],
    active: true,
    name: [{ text: patient.fullName }],
    gender: patient.sex,
    birthDate: patient.dateOfBirth,
    telecom: [
      ...(patient.phone ? [{ system: 'phone', value: patient.phone }] : []),
      ...(patient.email ? [{ system: 'email', value: patient.email }] : []),
    ],
  };
}

export function toFhirAppointment(appt: Appointment) {
  const statusMap: Record<Appointment['status'], string> = {
    scheduled: 'booked',
    checked_in: 'arrived',
    in_progress: 'arrived',
    completed: 'fulfilled',
    cancelled: 'cancelled',
    no_show: 'noshow',
  };
  return {
    resourceType: 'Appointment',
    id: appt.id,
    status: statusMap[appt.status] ?? 'booked',
    description: appt.reason,
    start: appt.startsAt,
    end: appt.endsAt,
    participant: [
      { actor: { reference: `Patient/${appt.patientId}` }, status: 'accepted' },
      { actor: { reference: `Practitioner/${appt.providerId}` }, status: 'accepted' },
    ],
  };
}

export function toFhirEncounter(enc: Encounter) {
  const statusMap: Record<Encounter['status'], string> = {
    planned: 'planned',
    in_progress: 'in-progress',
    completed: 'finished',
    cancelled: 'cancelled',
  };
  return {
    resourceType: 'Encounter',
    id: enc.id,
    status: statusMap[enc.status],
    subject: { reference: `Patient/${enc.patientId}` },
    period: { start: enc.startedAt ?? enc.createdAt, ...(enc.endedAt ? { end: enc.endedAt } : {}) },
    reasonCode: [{ text: enc.chiefComplaint }],
  };
}

export function toFhirObservation(order: LabOrder, result: LabResult) {
  return {
    resourceType: 'Observation',
    id: result.id,
    status: 'final',
    category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory' }] }],
    code: { coding: [{ system: 'urn:medicore:lab', code: order.testCode, display: order.testName }], text: order.testName },
    subject: { reference: `Patient/${result.patientId}` },
    effectiveDateTime: result.verifiedAt,
    ...(result.numericValue !== undefined
      ? {
          valueQuantity: {
            value: result.numericValue,
            unit: result.unit,
          },
        }
      : { valueString: result.textValue }),
    referenceRange:
      result.refLow !== undefined || result.refHigh !== undefined
        ? [
            {
              ...(result.refLow !== undefined ? { low: { value: result.refLow, unit: result.unit } } : {}),
              ...(result.refHigh !== undefined ? { high: { value: result.refHigh, unit: result.unit } } : {}),
            },
          ]
        : [],
    interpretation: [{ text: result.abnormalFlag }],
  };
}
