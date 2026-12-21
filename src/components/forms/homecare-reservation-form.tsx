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
import { normalizePhone } from '@/lib/phone';
import { baghdadDayKey } from '@/lib/time';

/** The form's service choice → the order's service type. */
const SERVICE_FOR: Record<string, string> = {
  general: 'NURSING',
  iv: 'NURSING',
  wound: 'NURSING',
  physio: 'PHYSIOTHERAPY',
  lab: 'HOME_BLOOD_DRAW',
  gp: 'HOME_VISIT',
  pediatric: 'HOME_VISIT',
  ortho: 'HOME_VISIT',
  cardio: 'HOME_VISIT',
  neuro: 'HOME_VISIT',
};

/** The same choice in words, for the call centre reading the request. */
const SERVICE_LABELS: Record<string, string> = {
  general: 'عناية تمريضية عامة',
  iv: 'تركيب مغذيات وزرق إبر',
  wound: 'تضميد جروح وعناية',
  physio: 'علاج طبيعي منزلي',
  lab: 'سحب عينات دم للتحاليل',
  gp: 'طبيب عام (باطنية)',
  pediatric: 'طبيب أطفال',
  ortho: 'طبيب عظام ومفاصل',
  cardio: 'طبيب قلبية',
  neuro: 'طبيب جملة عصبية',
};

/**
 * Asked for by name only. They carried prices written into this file — 5,000,
 * 3,000 and 2,000 — that no admin could change and nobody was ever charged.
 */
const EXTRAS = ['فحص سكر الدم', 'قياس ضغط الدم', 'قياس نسبة الأوكسجين'];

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

  // The submit was `setTimeout(1500)` and a success panel: nothing was saved,
  // so every home-care request a patient sent went nowhere. It now reaches the
  // call centre as a real request, with the assessment attached (#47).
  const { mutate: send } = useMutation(
    async (data: HomecareFormValues) =>
      apiFetch('/api/v1/me/requests', {
        method: 'POST',
        body: JSON.stringify({
          serviceType: SERVICE_FOR[data.serviceType] ?? (type === 'doctor' ? 'HOME_VISIT' : 'NURSING'),
          address: data.address,
          ...(data.notes?.trim() ? { notes: data.notes.trim() } : {}),
          intake: {
            healthStatus: data.healthStatus.trim(),
            careNeeds: data.careNeeds.trim(),
            preferredDate: data.date,
            service: SERVICE_LABELS[data.serviceType] ?? data.serviceType,
            contactName: data.fullName,
            contactPhone: normalizePhone(data.phone) ?? data.phone,
            ...(data.additionalServices?.length ? { additionalServices: data.additionalServices } : {}),
          },
        }),
      }),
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

        <FormField
          control={form.control}
          name="address"
          render={({ field }) => (
            <FormItem>
              <FormLabel>العنوان بالتفصيل</FormLabel>
              <FormControl>
                <Input placeholder="المنطقة، المحلة، الزقاق، الدار..." icon={<MapPin className="w-5 h-5" />} {...field} />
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
            {EXTRAS.map((name) => {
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
