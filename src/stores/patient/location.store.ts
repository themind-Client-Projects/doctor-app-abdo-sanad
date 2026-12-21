import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface LocationState {
  /** Governorate name, or null for every city. */
  selectedCity: string | null;
  /**
   * Whether the patient has answered the city question at all.
   *
   * `selectedCity: null` alone meant both "never asked" and "all of them", so
   * «كل المدن» could not be an answer — and once a city was picked there was no
   * way back: it filtered every doctor list for good.
   */
  hasChosenCity: boolean;
  isCitySelectorOpen: boolean;
  setCity: (city: string | null) => void;
  openCitySelector: () => void;
  closeCitySelector: () => void;
}

export const useLocationStore = create<LocationState>()(
  persist(
    (set) => ({
      selectedCity: null,
      hasChosenCity: false,
      isCitySelectorOpen: false,
      setCity: (city) => set({ selectedCity: city, hasChosenCity: true, isCitySelectorOpen: false }),
      openCitySelector: () => set({ isCitySelectorOpen: true }),
      closeCitySelector: () => set({ isCitySelectorOpen: false }),
    }),
    {
      name: 'patient-location-storage',
      partialize: (state) => ({
        selectedCity: state.selectedCity,
        hasChosenCity: state.hasChosenCity,
      }),
      // A device that stored a city before the flag existed has already chosen.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<LocationState>;
        return {
          ...current,
          selectedCity: saved.selectedCity ?? null,
          hasChosenCity: saved.hasChosenCity ?? Boolean(saved.selectedCity),
        };
      },
    }
  )
);
