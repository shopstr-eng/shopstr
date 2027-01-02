import { useEffect, useState, useContext, useMemo } from "react";
import { useRouter } from "next/router";
import { useForm, Controller } from "react-hook-form";
import { Button, Input, Image } from "@heroui/react";
import { ProfileMapContext } from "@/utils/context/context";
import {
  AVATARBADGEBUTTONCLASSNAMES,
  SHOPSTRBUTTONCLASSNAMES,
} from "@/utils/STATIC-VARIABLES";
import {
  SignerContext,
  NostrContext,
} from "@/components/utility-components/nostr-context-provider";
import { createNostrProfileEvent } from "@/utils/nostr/nostr-helper-functions";
import {
  applyFieldEdits,
  fetchNewerContent,
} from "@/utils/nostr/save-settings";
import { FileUploaderButton } from "@/components/utility-components/file-uploader";
import ShopstrSpinner from "@/components/utility-components/shopstr-spinner";

interface BuyerProfileFormProps {
  isOnboarding?: boolean;
}

const BuyerProfileForm = ({ isOnboarding }: BuyerProfileFormProps) => {
  const router = useRouter();
  const { nostr } = useContext(NostrContext);
  const [isUploadingProfile, setIsUploadingProfile] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [isFetchingProfile, setIsFetchingProfile] = useState(false);

  const { signer, pubkey: userPubkey } = useContext(SignerContext);

  const profileContext = useContext(ProfileMapContext);
  const { handleSubmit, control, reset, watch, setValue } = useForm({
    defaultValues: {
      picture: "",
      display_name: "",
      name: "",
    },
  });

  const watchPicture = watch("picture");
  const defaultImage = useMemo(() => {
    return "https://robohash.org/" + userPubkey;
  }, [userPubkey]);

  useEffect(() => {
    if (!userPubkey) return;
    setIsFetchingProfile(true);
    const profileMap = profileContext.profileData;
    const profile = profileMap.has(userPubkey)
      ? profileMap.get(userPubkey)
      : undefined;
    if (profile) {
      reset({
        picture: profile.content.picture || "",
        display_name: profile.content.display_name || "",
        name: profile.content.name || "",
      });
    }
    setIsFetchingProfile(false);
  }, [profileContext, userPubkey, reset]);

  const onSubmit = async (data: { [x: string]: string }) => {
    if (!userPubkey) {
      console.error("Cannot save profile: pubkey is undefined");
      return;
    }
    setIsUploadingProfile(true);
    try {
      const loadedProfile = profileContext.profileData.get(userPubkey);
      const existingProfile = loadedProfile?.content ?? {};

      let updatedData: Record<string, any> = {
        ...existingProfile,
        picture: data.picture || "",
        display_name: data.display_name || "",
        name: data.name || "",
      };

      if (!nostr || !signer) {
        console.error("Cannot save profile: nostr or signer is unavailable");
        return;
      }

      const newerProfile = await fetchNewerContent(
        nostr,
        userPubkey,
        0,
        loadedProfile?.created_at
      );
      if (newerProfile) {
        updatedData = applyFieldEdits(
          updatedData,
          existingProfile,
          newerProfile
        );
      }

      const signedProfileEvent = await createNostrProfileEvent(
        nostr,
        signer,
        JSON.stringify(updatedData)
      );
      profileContext.updateProfileData({
        pubkey: userPubkey,
        content: updatedData,
        created_at: signedProfileEvent.created_at,
      });
      setIsSaved(true);
      setTimeout(() => setIsSaved(false), 3000);

      if (isOnboarding) {
        router.push("/onboarding/wallet?type=buyer");
      }
    } catch (error) {
      console.error("Failed to save user profile:", error);
    } finally {
      setIsUploadingProfile(false);
    }
  };

  if (isFetchingProfile) {
    return <ShopstrSpinner />;
  }

  return (
    <>
      <div className="mb-16 flex items-center justify-center">
        <div className="relative h-24 w-24 overflow-visible">
          <FileUploaderButton
            isIconOnly
            className={AVATARBADGEBUTTONCLASSNAMES}
            containerClassName="absolute right-[-0.5rem] bottom-[-0.5rem] z-20"
            imgCallbackOnUpload={(imgUrl) => setValue("picture", imgUrl)}
          />
          {watchPicture ? (
            <Image
              src={watchPicture}
              alt="User Profile Picture"
              className="h-24 w-24 rounded-full object-cover"
            />
          ) : (
            <Image
              src={defaultImage}
              alt="User Profile Picture"
              className="h-24 w-24 rounded-full object-cover"
            />
          )}
        </div>
      </div>

      <form onSubmit={handleSubmit(onSubmit as any)} className="space-y-4">
        <Controller
          name="display_name"
          control={control}
          render={({
            field: { onChange, onBlur, value },
            fieldState: { error },
          }) => {
            const isErrored = error !== undefined;
            const errorMessage: string = error?.message ? error.message : "";
            return (
              <Input
                className="text-light-text dark:text-dark-text pb-4"
                classNames={{
                  label: "text-light-text dark:text-dark-text text-lg",
                }}
                variant="bordered"
                fullWidth={true}
                label="Display name"
                labelPlacement="outside"
                isInvalid={isErrored}
                errorMessage={errorMessage}
                placeholder="Add your display name . . ."
                onChange={onChange}
                onBlur={onBlur}
                value={value}
              />
            );
          }}
        />

        <Controller
          name="name"
          control={control}
          render={({
            field: { onChange, onBlur, value },
            fieldState: { error },
          }) => {
            const isErrored = error !== undefined;
            const errorMessage: string = error?.message ? error.message : "";
            return (
              <Input
                className="text-light-text dark:text-dark-text pb-4"
                classNames={{
                  label: "text-light-text dark:text-dark-text text-lg",
                }}
                variant="bordered"
                fullWidth={true}
                label="Username"
                labelPlacement="outside"
                isInvalid={isErrored}
                errorMessage={errorMessage}
                placeholder="Add your username . . ."
                onChange={onChange}
                onBlur={onBlur}
                value={value}
              />
            );
          }}
        />

        <Button
          className={`mb-4 w-full ${SHOPSTRBUTTONCLASSNAMES}`}
          type="submit"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleSubmit(onSubmit as any)();
            }
          }}
          isDisabled={isUploadingProfile}
          isLoading={isUploadingProfile}
        >
          {isSaved ? "✅ Saved!" : "Save Profile"}
        </Button>
      </form>
    </>
  );
};

export default BuyerProfileForm;
