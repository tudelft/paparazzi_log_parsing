// Booking providers of the loaded modules: locations booked elsewhere other than by mail (page hook
// agenda.booking_provider; what each does is in TECHNICAL.md, Booking providers).
const bookingProviders = Modules.call('agenda.booking_provider').filter(Boolean);
const providerOf = booking => booking && bookingProviders.find(p => p.mode === booking.mode);
