'use client';

import { useAuthGuard } from '@/hooks/use-auth-guard';

import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { User, Phone, MapPin, Syringe, Calendar, CheckCircle2 } from 'lucide-react';

import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/shared/forms/form';
import { Input } from '@/components/shared/forms/input';
import { Textarea } from '@/components/shared/forms/textarea';
import { Select } from '@/components/shared/forms/select';
import { apiFetch, useMutation } from '@/hooks/use-mutation';
import { clearHomecareDraft, readHomecareDraft, saveHomecareDraft } from '@/lib/homecare-draft';
import { localPhone, normalizePhone } from '@/lib/phone';
import { useMe } from '@/hooks/use-me';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { STALE_TIME } from '@/lib/request-cache';
import { baghdadDayKey } from '@/lib/time';
import { HOME_CARE_EXTRAS, HOME_CARE_SERVICES } from '@/lib/choices';

const homecareSchema = z.object({
  fullName: z.string().min(3, { message: 'الاسم يجب أن يحتوي على 3 أحرف على الأقل' }),
  phone: z
    .string()
    // The rule sign-in uses. The pattern here wanted 10 digits, and an Iraqi
    // mobile has 11: it refused every real number.
    .refine((v) => normalizePhone(v) !== null, { message: 'رقم الهاتف غير صالح — مثال: 07701234567' }),
  serviceType: z.string().min(1, { message: 'يرجى اختيار نوع الخدمة' }),
  date: z
    .string()
    .min(1, { message: 'يرجى تحديد التاريخ' })
    .refine((v) => v >= baghdadDayKey(new Date()), { message: 'اختر اليوم أو يوماً قادماً' }),
  governorateId: z.string().min(1, { message: 'اختر المحافظة' }),
  area: z.string().trim().min(1, { message: 'اكتب المنطقة' }).max(120),
  address: z.string().min(5, { message: 'يرجى كتابة العنوان بالتفصيل' }),
  // #47 — «استمارة بيانات وتقييم حالة المريض (تتضمن الحالة الصحية، الاحتياجات
  // التمريضية/الطبية، العنوان، والملاحظات)» so the call centre can choose
  // «الكادر المناسب».
  healthStatus: z.string().trim().min(3, { message: 'صف حالة المريض الصحية' }),
  careNeeds: z.string().trim().min(3, { message: 'اذكر الاحتياجات التمريضية أو الطبية' }),
  notes: z.string().optional(),
  additionalServices: z.array(z.string()).optional(),
});

type HomecareFormValues = z.infer<typeof homecareSchema>;
type Governorate = { id: string; name: string; areas: string[] | null };

interface HomecareReservationFormProps {
  centerName?: string;
  type?: 'nursing' | 'doctor';
  onSuccess?: () => void;
}

export function HomecareReservationForm({ centerName, type = 'nursing', onSuccess }: HomecareReservationFormProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  const form = useForm<HomecareFormValues>({
    resolver: zodResolver(homecareSchema),
    defaultValues: {
      fullName: '',
      phone: '',
      serviceType: '',
      date: '',
      governorateId: '',
      area: '',
      address: '',
      healthStatus: '',
      careNeeds: '',
      notes: '',
      additionalServices: [],
    },
  });

  const { ensureSignedIn, isSignedIn, isLoading: checkingSession } = useAuthGuard();

  // Back from sign-in: the form as the guest left it.
  useEffect(() => {
    const draft = readHomecareDraft();
    if (draft?.type === type) form.reset({ ...form.getValues(), ...draft.values });
    // On mount only — the form owns its values from here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The account's own number, unless one is typed. The name is not filled in:
  // home care is often asked for a parent, and a wrong name there is a mistake.
  const { user } = useMe();
  const myPhone = localPhone(user?.phone);
  useEffect(() => {
    if (myPhone && !form.getValues('phone')) form.setValue('phone', myPhone);
  }, [form, myPhone]);

  // Where the visit is. The saved place is only the starting point: the request
  // used to carry it even when the address was a relative's in another city.
  const { data: governorates } = useDashboardData<Governorate[]>({
    url: '/api/public/governorates',
    staleTime: STALE_TIME.reference,
  });
  useEffect(() => {
    if (!user?.governorateId || form.getValues('governorateId')) return;
    form.setValue('governorateId', user.governorateId);
    if (user.area && !form.getValues('area')) form.setValue('area', user.area);
  }, [form, user?.governorateId, user?.area]);
  const areas = governorates?.find((g) => g.id === form.watch('governorateId'))?.areas ?? [];

  // The submit was `setTimeout(1500)` and a success panel: nothing was saved,
  // so every home-care request a patient sent went nowhere. It now reaches the
  // call centre as a real request, with the assessment attached (#47).
  const { mutate: send } = useMutation(
    async (data: HomecareFormValues) => {
      const chosen = HOME_CARE_SERVICES[data.serviceType as keyof typeof HOME_CARE_SERVICES];
      return apiFetch('/api/v1/me/requests', {
        method: 'POST',
        body: JSON.stringify({
          serviceType: chosen?.serviceType ?? (type === 'doctor' ? 'HOME_VISIT' : 'NURSING'),
          governorateId: data.governorateId,
          area: data.area,
          address: data.address,
          ...(data.notes?.trim() ? { notes: data.notes.trim() } : {}),
          intake: {
            healthStatus: data.healthStatus.trim(),
            careNeeds: data.careNeeds.trim(),
            preferredDate: data.date,
            service: chosen?.label ?? data.serviceType,
            contactName: data.fullName,
            contactPhone: normalizePhone(data.phone) ?? data.phone,
            ...(data.additionalServices?.length ? { additionalServices: data.additionalServices } : {}),
          },
        }),
      });
    },
    { successMessage: null }
  );

  const onSubmit = async (data: HomecareFormValues) => {
    // This form is rendered by BOTH /homecare and the /nursing drawer, so the
    // gate lives here as well as at the drawer — /homecare renders it inline
    // with no drawer to gate.
    if (!isSignedIn && !checkingSession) saveHomecareDraft({ type, values: data });
    if (!ensureSignedIn()) return;
    setIsSubmitting(true);
    const sent = await send(data);
    setIsSubmitting(false);
    if (sent === undefined) return; // the error toast has already said why
    clearHomecareDraft();
    setIsSuccess(true);
    
    setTimeout(() => {
      if (onSuccess) onSuccess();
    }, 2000);
  };

  if (isSuccess) {
    return (
      <div className="flex flex-col items-center justify-center py-10 text-center">
        <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mb-4">
          <CheckCircle2 className="w-8 h-8" />
        </div>
        <h3 className="text-xl font-bold text-gray-900 mb-2">تم استلام طلبك بنجاح!</h3>
        <p className="text-gray-500 text-sm">سيتم التواصل معك قريباً لتأكيد الموعد {centerName ? `مع ${centerName}` : ''}</p>
      </div>
    );
  }

  return (
    <Form {...form}>
      <form noValidate onSubmit={form.handleSubmit(onSubmit)} className="space-y-5 text-right">
        
        <FormField
          control={form.control}
          name="fullName"
          render={({ field }) => (
            <FormItem>
              <FormLabel>اسم المريض الثلاثي</FormLabel>
              <FormControl>
                <Input placeholder="مثال: أحمد محمد علي" icon={<User className="w-5 h-5" />} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="phone"
          render={({ field }) => (
            <FormItem>
              <FormLabel>رقم الهاتف للتواصل</FormLabel>
              <FormControl>
                <Input type="tel" placeholder="07XX XXX XXXX" icon={<Phone className="w-5 h-5" />} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="serviceType"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{type === 'nursing' ? 'نوع الخدمة المطلوبة' : 'التخصص الطبي المطلوب'}</FormLabel>
              <FormControl>
                <Select icon={<Syringe className="w-5 h-5" />} {...field}>
                  <option value="" disabled>
                    {type === 'nursing' ? 'اختر نوع الخدمة...' : 'اختر التخصص...'}
                  </option>
                  {type === 'nursing' ? (
                    <>
                      <option value="general">عناية تمريضية عامة</option>
                      <option value="iv">تركيب مغذيات وزرق إبر</option>
                      <option value="wound">تضميد جروح وعناية</option>
                      <option value="physio">علاج طبيعي منزلي</option>
                      <option value="lab">سحب عينات دم للتحاليل</option>
                    </>
                  ) : (
                    <>
                      <option value="gp">طبيب عام (باطنية)</option>
                      <option value="pediatric">طبيب أطفال</option>
                      <option value="ortho">طبيب عظام ومفاصل</option>
                      <option value="cardio">طبيب قلبية</option>
                      <option value="neuro">طبيب جملة عصبية</option>
                    </>
                  )}
                </Select>
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="date"
          render={({ field }) => (
            <FormItem>
              <FormLabel>تاريخ الزيارة المطلوب</FormLabel>
              <FormControl>
                <Input type="date" min={baghdadDayKey(new Date())} icon={<Calendar className="w-5 h-5" />} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <div className="grid grid-cols-2 gap-3">
          <FormField
            control={form.control}
            name="governorateId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>المحافظة</FormLabel>
                <FormControl>
                  <Select
                    {...field}
                    onChange={(e) => {
                      field.onChange(e);
                      // The area belongs to the governorate that was chosen.
                      form.setValue('area', '');
                    }}
                  >
                    <option value="" disabled>اختر...</option>
                    {(governorates ?? []).map((g) => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </Select>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="area"
            render={({ field }) => (
              <FormItem>
                <FormLabel>المنطقة</FormLabel>
                <FormControl>
                  <Input list="homecare-areas" maxLength={120} {...field} />
                </FormControl>
                <datalist id="homecare-areas">
                  {areas.map((a) => (
                    <option key={a} value={a} />
                  ))}
                </datalist>
                <FormMessage />
              </FormItem>
            )}
          />
        </div>

        <FormField
          control={form.control}
          name="address"
          render={({ field }) => (
            <FormItem>
              <FormLabel>العنوان بالتفصيل</FormLabel>
              <FormControl>
                <Input placeholder="المحلة، الزقاق، الدار، أقرب نقطة دالة" icon={<MapPin className="w-5 h-5" />} {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="healthStatus"
          render={({ field }) => (
            <FormItem>
              <FormLabel>الحالة الصحية للمريض</FormLabel>
              <FormControl>
                <Textarea placeholder="مثال: كبير في السن، طريح الفراش، مصاب بالسكري..." {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="careNeeds"
          render={({ field }) => (
            <FormItem>
              <FormLabel>الاحتياجات التمريضية / الطبية</FormLabel>
              <FormControl>
                <Textarea placeholder="مثال: تغيير ضماد يومي، قياس سكر، إعطاء حقن..." {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="notes"
          render={({ field }) => (
            <FormItem>
              <FormLabel>ملاحظات إضافية (اختياري)</FormLabel>
              <FormControl>
                <Textarea placeholder="أية تفاصيل طبية أو إرشادات للوصول للمنزل..." {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Additional Services */}
        <div className="space-y-3 pt-2">
          <FormLabel>خدمات إضافية (اختياري)</FormLabel>
          <p className="text-xs text-gray-500">يخبرك مركز الاتصال بسعرها عند تأكيد الزيارة.</p>
          <div className="space-y-2">
            {HOME_CARE_EXTRAS.map((name) => {
              const current = form.watch('additionalServices') ?? [];
              const isSelected = current.includes(name);

              return (
                <label key={name} className={`flex items-center gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors active:scale-[0.98] ${isSelected ? 'border-primary bg-primary/5' : 'border-gray-200 hover:border-gray-300'}`}>
                  <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={isSelected}
                    onChange={(e) =>
                      form.setValue(
                        'additionalServices',
                        e.target.checked ? [...current, name] : current.filter((n) => n !== name)
                      )
                    }
                  />
                  <span className={`w-5 h-5 rounded flex items-center justify-center border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-primary/40 ${isSelected ? 'bg-primary border-primary' : 'border-gray-300'}`}>
                    {isSelected && <CheckCircle2 className="w-3.5 h-3.5 text-white" />}
                  </span>
                  <span className="text-sm font-medium text-gray-700">{name}</span>
                </label>
              );
            })}
          </div>
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full bg-primary hover:bg-primary/90 text-white font-bold py-4 rounded-2xl shadow-lg shadow-primary/30 transition-colors active:scale-95 disabled:opacity-70 disabled:cursor-not-allowed mt-4"
        >
          {isSubmitting ? 'جاري إرسال الطلب...' : 'تأكيد الحجز'}
        </button>

        <div className="mt-6 pt-6 border-t border-gray-100 text-right text-xs text-gray-500 leading-relaxed">
          <p className="font-semibold text-gray-700 mb-3 text-sm">الرجاء العلم:</p>
          <ul className="list-disc list-inside space-y-2 opacity-90 marker:text-gray-400">
            <li>المنصة ليست منشأة طبية وإنما هي وسيط بين مقدمي الخدمة الصحية المرخصين والمرضى عن طريق موقعها الإلكتروني / تطبيقات الهاتف.</li>
            <li>لا تحل المنصة محل علاقة طبيب الرعاية الأولية الموجودة.</li>
            <li>تخضع الخدمات الطبية التي يقدمها مقدمي الخدمات الصحية لحكمهم المهني.</li>
            <li>لا تضمن المنصة كتابة وصفة طبية.</li>
            <li>لا يصف الأطباء ومقدمي الخدمات المواد الخاضعة للتحكم والأدوية المدرجة على الجداول المخدرة والأدوية غير العلاجية وبعض الأدوية الأخرى التي قد تكون ضارة بسبب احتمال إساءة استخدامها.</li>
            <li>جميع البيانات التي يتم جمعها من المرضى يتم استخدامها وفقاً للقوانين واللوائح للحفاظ على خصوصيتك.</li>
          </ul>
        </div>
      </form>
    </Form>
  );
}
