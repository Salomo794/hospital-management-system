'use strict';

// Who may do what with insurance, in one place so the routes and the tests
// cannot drift apart.
//
// Reading the insurer list is needed by everyone who registers or looks up a
// patient. Changing insurers, and working claims, stays with the billing team.
module.exports = {
  CLINICAL_ROLES_FOR_INSURERS_READ: ['admin', 'receptionist', 'doctor', 'nurse'],
  CLAIM_ROLES: ['admin', 'receptionist'],
  INSURER_TYPES: ['national', 'community', 'private'],
};
